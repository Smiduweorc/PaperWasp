package task

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"paperwasp/worker/internal/fake"
	"paperwasp/worker/internal/gateway"
	"paperwasp/worker/internal/metrics"
	"paperwasp/worker/internal/sandbox"
	"paperwasp/worker/internal/scan"
	"paperwasp/worker/internal/storage"
)

var message = gateway.Message{TaskID: "0b9f", Attempt: 1, Token: fake.Token}

type scanner struct{ err error }

func (s scanner) Version(context.Context) (string, error)               { return "Test 1", nil }
func (s scanner) File(context.Context, io.ReaderAt, int64, int64) error { return s.err }

// writes returns a converter that leaves this result.
func writes(content string) func(context.Context, sandbox.Run) (sandbox.Result, error) {
	return func(_ context.Context, run sandbox.Run) (sandbox.Result, error) {
		run.OnProgress(50)
		err := os.WriteFile(filepath.Join(run.Work, "output"), []byte(content), 0o600)
		return sandbox.Result{CPUMillis: 812}, err
	}
}

// waits returns a converter that only a cancel can stop.
func waits(ctx context.Context, _ sandbox.Run) (sandbox.Result, error) {
	<-ctx.Done()
	return sandbox.Result{}, context.Cause(ctx)
}

func newRunner(t *testing.T, server *fake.Server, log io.Writer) *Runner {
	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	runner := &Runner{
		Gateway:    &gateway.Client{Base: base, HTTP: http.DefaultClient},
		Storage:    &storage.Client{HTTP: http.DefaultClient, RetryPause: time.Millisecond},
		Scanner:    scanner{},
		ScratchDir: t.TempDir(),
		WorkerID:   "test",
		Slots:      1,
		Metrics:    &metrics.Metrics{},
		Log:        slog.New(slog.NewJSONHandler(log, nil)),
		Convert:    writes("0123456789"),
	}
	t.Cleanup(func() {
		left, err := os.ReadDir(runner.ScratchDir)
		if err != nil || len(left) != 0 {
			t.Errorf("scratch folder still holds %v, %v", left, err)
		}
	})
	return runner
}

func expectReport(t *testing.T, server *fake.Server, outcome, errorCode string) *gateway.Report {
	t.Helper()
	report := server.Report(t)
	if report == nil {
		t.Fatal("finish was not called")
	}
	code := ""
	if report.ErrorCode != nil {
		code = *report.ErrorCode
	}
	if report.Outcome != outcome || code != errorCode {
		t.Fatalf("got %q %q, want %q %q", report.Outcome, code, outcome, errorCode)
	}
	return report
}

func TestResultIsUploadedInParts(t *testing.T) {
	server := fake.New(t, []byte("input"), "png", "jpeg")
	server.PartBytes = 4
	if decision := newRunner(t, server, io.Discard).Run(t.Context(), message); decision != Acknowledge {
		t.Fatal("decision", decision)
	}
	report := expectReport(t, server, "completed", "")
	want := []gateway.Part{{Number: 1, ETag: `"etag-1"`}, {Number: 2, ETag: `"etag-2"`}, {Number: 3, ETag: `"etag-3"`}}
	if !slices.Equal(report.Parts, want) || report.CPUMillis != 812 {
		t.Errorf("report %+v", report)
	}
	if string(server.Result()) != "0123456789" {
		t.Errorf("uploaded %q", server.Result())
	}
}

func TestResultSizes(t *testing.T) {
	for content, parts := range map[string]int{"": 1, "123": 1, "1234": 1, "12345": 2, "12345678": 2} {
		server := fake.New(t, []byte("input"), "png", "jpeg")
		server.PartBytes = 4
		runner := newRunner(t, server, io.Discard)
		runner.Convert = writes(content)
		runner.Run(t.Context(), message)
		if report := expectReport(t, server, "completed", ""); len(report.Parts) != parts {
			t.Errorf("%d bytes gave %d parts, want %d", len(content), len(report.Parts), parts)
		}
		if string(server.Result()) != content {
			t.Errorf("uploaded %q, want %q", server.Result(), content)
		}
	}
}

func TestConverterOutcomes(t *testing.T) {
	cases := []struct {
		name               string
		ran                sandbox.Result
		outcome, errorCode string
	}{
		{"invalid", sandbox.Result{ExitCode: 21}, "invalid", "invalid_input"},
		{"encrypted", sandbox.Result{ExitCode: 22}, "invalid", "encrypted_input"},
		{"too large", sandbox.Result{ExitCode: 23}, "failed", "output_too_large"},
		{"memory", sandbox.Result{ExitCode: 24}, "failed", "out_of_memory"},
		{"crash", sandbox.Result{ExitCode: 139}, "failed", "converter_failed"},
		{"bubblewrap's own error", sandbox.Result{ExitCode: 1}, "failed", "converter_failed"},
		{"stopped for time", sandbox.Result{ExitCode: 137, Reason: sandbox.Timeout}, "failed", "timeout"},
		{"no result left", sandbox.Result{ExitCode: 0}, "failed", "converter_failed"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			server := fake.New(t, []byte("input"), "png", "jpeg")
			runner := newRunner(t, server, io.Discard)
			runner.Convert = func(context.Context, sandbox.Run) (sandbox.Result, error) { return c.ran, nil }
			if decision := runner.Run(t.Context(), message); decision != Acknowledge {
				t.Error("decision", decision)
			}
			expectReport(t, server, c.outcome, c.errorCode)
			if server.Calls("output") != 0 {
				t.Error("asked for upload addresses")
			}
		})
	}
}

func TestScan(t *testing.T) {
	cases := []struct {
		name               string
		err                error
		outcome, errorCode string
	}{
		{"finding", scan.ErrInfected, "infected", "infected"},
		{"scanner gone", scan.ErrFailed, "failed", "scan_failed"},
		{"oversize", scan.ErrTooLarge, "failed", "scan_failed"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			server := fake.New(t, []byte("input"), "png", "jpeg")
			server.Task.Scan.Enabled = true
			runner := newRunner(t, server, io.Discard)
			runner.Scanner = scanner{c.err}
			converted := false
			runner.Convert = func(ctx context.Context, run sandbox.Run) (sandbox.Result, error) {
				converted = true
				return writes("x")(ctx, run)
			}
			runner.Run(t.Context(), message)
			expectReport(t, server, c.outcome, c.errorCode)
			if converted != (c.outcome == "completed") {
				t.Error("converted:", converted)
			}
		})
	}
}

type searcher struct{ err error }

func (s searcher) File(context.Context, string, string, int64) error { return s.err }

func TestScanSettings(t *testing.T) {
	small, large := int64(1), int64(1000)
	const pieces, whole = "Test 1, in pieces; YARA-X, whole", "Test 1; YARA-X, whole"
	cases := []struct {
		name    string
		rules   gateway.Scan
		scanner Scanner
		search  error
		verdict string
		code    string
	}{
		{"off", gateway.Scan{Patterns: "all"}, scanner{scan.ErrInfected}, scan.ErrInfected, "", ""},
		{"on, but none here", gateway.Scan{Enabled: true}, nil, nil, "", "scan_failed"},
		{"large, in pieces", gateway.Scan{Enabled: true, PieceBytes: &small, Patterns: "large"}, scanner{}, nil, pieces, ""},
		{"large, but small", gateway.Scan{Enabled: true, PieceBytes: &large, Patterns: "large"}, scanner{}, scan.ErrInfected, "Test 1", ""},
		{"every file", gateway.Scan{Enabled: true, Patterns: "all"}, scanner{}, nil, whole, ""},
		{"pattern found", gateway.Scan{Enabled: true, Patterns: "all"}, scanner{}, scan.ErrInfected, "", "infected"},
		{"never", gateway.Scan{Enabled: true, PieceBytes: &small, Patterns: "off"}, scanner{}, scan.ErrInfected, "Test 1, in pieces", ""},
		// Accepting too large documents does not excuse a small one that could not be unpacked.
		{"cannot unpack", gateway.Scan{Enabled: true, AcceptUnscannable: true}, scanner{scan.ErrTooLarge}, nil, "", "scan_failed"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			server := fake.New(t, []byte("input"), "png", "jpeg")
			server.Task.Scan = c.rules
			runner := newRunner(t, server, io.Discard)
			runner.Scanner, runner.Searcher = c.scanner, searcher{c.search}
			runner.Convert = writes("x")
			runner.Run(t.Context(), message)
			outcome := map[string]string{"": "completed", "infected": "infected", "scan_failed": "failed"}[c.code]
			report := expectReport(t, server, outcome, c.code)
			verdict := ""
			if report.Scan != nil {
				verdict = *report.Scan
			}
			if verdict != c.verdict {
				t.Errorf("verdict %q, want %q", verdict, c.verdict)
			}
		})
	}
}

func TestStorageRetries(t *testing.T) {
	cases := []struct {
		call      string
		failTimes int
		outcome   string
		errorCode string
		calls     int
	}{
		{"download", 2, "completed", "", 3},
		{"download", -1, "failed", "storage_failed", 3},
		{"upload", 2, "completed", "", 3},
		{"upload", -1, "failed", "storage_failed", 3},
	}
	for _, c := range cases {
		server := fake.New(t, []byte("input"), "png", "jpeg")
		server.Status[c.call], server.FailTimes[c.call] = http.StatusServiceUnavailable, c.failTimes
		newRunner(t, server, io.Discard).Run(t.Context(), message)
		expectReport(t, server, c.outcome, c.errorCode)
		if server.Calls(c.call) != c.calls {
			t.Errorf("%s: %d calls, want %d", c.call, server.Calls(c.call), c.calls)
		}
	}
}

func TestInputWithAnotherSize(t *testing.T) {
	server := fake.New(t, []byte("input"), "png", "jpeg")
	runner := newRunner(t, server, io.Discard)
	path := filepath.Join(t.TempDir(), "input")
	for _, size := range []int64{4, 6} {
		address := server.URL + "/storage/download?X-Signature=" + fake.Signature
		if err := runner.Storage.Download(t.Context(), address, path, size); !errors.Is(err, storage.ErrTransfer) {
			t.Errorf("size %d: %v", size, err)
		}
	}
}

func TestLostTaskIsAcknowledgedWithoutReport(t *testing.T) {
	for _, status := range []int{401, 404, 409} {
		server := fake.New(t, []byte("input"), "png", "jpeg")
		server.Status["claim"], server.FailTimes["claim"] = status, -1
		if decision := newRunner(t, server, io.Discard).Run(t.Context(), message); decision != Acknowledge {
			t.Errorf("claim %d: decision %d", status, decision)
		}
		if server.Report(t) != nil || server.Calls("download") != 0 {
			t.Errorf("claim %d: went on", status)
		}
	}

	server := fake.New(t, []byte("input"), "png", "jpeg")
	server.Status["heartbeat"], server.FailTimes["heartbeat"] = http.StatusConflict, -1
	runner := newRunner(t, server, io.Discard)
	runner.Convert = waits
	if decision := runner.Run(t.Context(), message); decision != Acknowledge {
		t.Error("lost lease: decision", decision)
	}
	if server.Report(t) != nil {
		t.Error("lost lease: finish was called")
	}
}

func TestCancelReportsFailureWithoutUpload(t *testing.T) {
	server := fake.New(t, []byte("input"), "png", "jpeg")
	server.Cancel = true
	runner := newRunner(t, server, io.Discard)
	runner.Convert = waits
	if decision := runner.Run(t.Context(), message); decision != Acknowledge {
		t.Error("decision", decision)
	}
	expectReport(t, server, "failed", "")
	if server.Calls("output") != 0 {
		t.Error("asked for upload addresses")
	}
}

func TestGatewayDownThenBack(t *testing.T) {
	server := fake.New(t, []byte("input"), "png", "jpeg")
	for _, call := range []string{"claim", "finish"} {
		server.Status[call], server.FailTimes[call] = http.StatusServiceUnavailable, 1
	}
	if decision := newRunner(t, server, io.Discard).Run(t.Context(), message); decision != Acknowledge {
		t.Error("decision", decision)
	}
	expectReport(t, server, "completed", "")
	if server.Calls("finish") != 2 {
		t.Error("finish calls", server.Calls("finish"))
	}
}

func TestGatewayStaysDown(t *testing.T) {
	server := fake.New(t, []byte("input"), "png", "jpeg")
	server.Status["finish"], server.FailTimes["finish"] = http.StatusBadGateway, -1
	runner := newRunner(t, server, io.Discard)
	runner.Gateway.RetryFor = 2 * time.Second
	if decision := runner.Run(t.Context(), message); decision != Requeue {
		t.Error("decision", decision)
	}
}

func TestRefusedSizeAndReport(t *testing.T) {
	server := fake.New(t, []byte("input"), "png", "jpeg")
	server.Status["output"], server.FailTimes["output"] = http.StatusRequestEntityTooLarge, -1
	newRunner(t, server, io.Discard).Run(t.Context(), message)
	expectReport(t, server, "failed", "output_too_large")

	server = fake.New(t, []byte("input"), "png", "jpeg")
	server.Status["finish"], server.FailTimes["finish"] = http.StatusBadRequest, 1
	if decision := newRunner(t, server, io.Discard).Run(t.Context(), message); decision != Acknowledge {
		t.Error("one refused finish: decision", decision)
	}
	expectReport(t, server, "failed", "converter_failed")

	server = fake.New(t, []byte("input"), "png", "jpeg")
	server.Status["claim"], server.FailTimes["claim"] = http.StatusBadRequest, -1
	if decision := newRunner(t, server, io.Discard).Run(t.Context(), message); decision != Reject {
		t.Error("refused claim: decision", decision)
	}
}

func TestDrainReturnsTheMessage(t *testing.T) {
	server := fake.New(t, []byte("input"), "png", "jpeg")
	runner := newRunner(t, server, io.Discard)
	runner.Convert = waits
	ctx, stop := context.WithCancelCause(t.Context())
	time.AfterFunc(100*time.Millisecond, func() { stop(ErrDraining) })
	if decision := runner.Run(ctx, message); decision != Requeue {
		t.Error("decision", decision)
	}
	if server.Report(t) != nil {
		t.Error("finish was called")
	}
}

func TestResultThatIsNotAFile(t *testing.T) {
	secret := filepath.Join(t.TempDir(), "client.key")
	if err := os.WriteFile(secret, []byte("PRIVATE KEY"), 0o600); err != nil {
		t.Fatal(err)
	}
	leave := map[string]func(path string) error{
		"link":   func(path string) error { return os.Symlink(secret, path) },
		"folder": func(path string) error { return os.Mkdir(path, 0o700) },
	}
	for name, make := range leave {
		t.Run(name, func(t *testing.T) {
			server := fake.New(t, []byte("input"), "png", "jpeg")
			runner := newRunner(t, server, io.Discard)
			runner.Convert = func(_ context.Context, run sandbox.Run) (sandbox.Result, error) {
				return sandbox.Result{}, make(filepath.Join(run.Work, "output"))
			}
			runner.Run(t.Context(), message)
			expectReport(t, server, "failed", "converter_failed")
			if len(server.Result()) != 0 {
				t.Errorf("uploaded %q", server.Result())
			}
		})
	}
}

func TestLockedScratchFolderIsWiped(t *testing.T) {
	server := fake.New(t, []byte("input"), "png", "jpeg")
	runner := newRunner(t, server, io.Discard)
	runner.Convert = func(ctx context.Context, run sandbox.Run) (sandbox.Result, error) {
		locked := filepath.Join(run.Work, "a", "b")
		err := errors.Join(os.MkdirAll(locked, 0o700), os.WriteFile(filepath.Join(locked, "file"), nil, 0),
			os.Chmod(locked, 0), os.Chmod(filepath.Dir(locked), 0))
		if err != nil {
			return sandbox.Result{}, err
		}
		return writes("x")(ctx, run)
	}
	runner.Run(t.Context(), message)
	expectReport(t, server, "completed", "")
}

func TestLogsHoldNoSecrets(t *testing.T) {
	var log bytes.Buffer
	server := fake.New(t, []byte("input"), "png", "jpeg")
	runner := newRunner(t, server, &log)
	runner.Run(t.Context(), message)

	// A dead gateway and storage put addresses into net/http's errors.
	server.Status["upload"], server.FailTimes["upload"] = 500, -1
	runner.Run(t.Context(), message)
	dead, _ := url.Parse("http://127.0.0.1:1/" + fake.Signature)
	runner.Gateway = &gateway.Client{Base: dead, HTTP: http.DefaultClient, RetryFor: time.Millisecond}
	runner.Run(t.Context(), message)

	if !strings.Contains(log.String(), `"outcome":"completed"`) || !strings.Contains(log.String(), `"outcome":"requeued"`) {
		t.Fatal("the log misses a task:", log.String())
	}
	if strings.Contains(log.String(), "SECRET") || strings.Contains(log.String(), "http://") {
		t.Error("the log holds a secret or an address:", log.String())
	}
}

func TestPrepareScratch(t *testing.T) {
	runner := &Runner{ScratchDir: t.TempDir(), Log: slog.New(slog.DiscardHandler)}
	left := filepath.Join(runner.ScratchDir, "task-123", "work")
	if err := os.MkdirAll(left, 0o700); err != nil {
		t.Fatal(err)
	}
	lock, err := runner.PrepareScratch()
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if _, err := os.Stat(filepath.Dir(left)); !errors.Is(err, os.ErrNotExist) {
		t.Error("the old task folder is still there")
	}
	if _, err := runner.PrepareScratch(); err == nil {
		t.Error("two workers share a scratch folder")
	}
}
