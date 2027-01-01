//go:build e2e

// Package e2e runs real conversions in the real sandbox. e2e/run.sh starts it inside each
// image, with FAMILY, FIXTURES (a folder with png.png, docx.docx and so on, and pairs.json
// from catalogue.ts) and OUT, where results are kept for a look from outside.
package e2e

import (
	"encoding/json"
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
	"paperwasp/worker/internal/storage"
	"paperwasp/worker/internal/task"
)

var family = os.Getenv("FAMILY")

type pair struct{ Family, From, To string }

func pairs(t testing.TB) []pair {
	content, err := os.ReadFile(filepath.Join(os.Getenv("FIXTURES"), "pairs.json"))
	if err != nil {
		t.Fatal(err)
	}
	var all, mine []pair
	if err := json.Unmarshal(content, &all); err != nil {
		t.Fatal(err)
	}
	for _, p := range all {
		if p.Family == family {
			mine = append(mine, p)
		}
	}
	if len(mine) == 0 {
		t.Fatal("no pairs for", family)
	}
	return mine
}

func fixture(t testing.TB, name string) []byte {
	content, err := os.ReadFile(filepath.Join(os.Getenv("FIXTURES"), name))
	if err != nil {
		t.Fatal(err)
	}
	return content
}

// convert sends one file through a whole task and returns the outcome with its error code.
func convert(t testing.TB, input []byte, from, to string, change func(*gateway.Task)) (string, *fake.Server) {
	server := fake.New(t, input, from, to)
	if change != nil {
		change(&server.Task)
	}
	return run(t, server), server
}

func run(t testing.TB, server *fake.Server) string {
	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	scratch, err := os.MkdirTemp("/scratch", "e2e-")
	if err != nil {
		t.Fatal(err)
	}
	runner := &task.Runner{
		Gateway:    &gateway.Client{Base: base, HTTP: http.DefaultClient},
		Storage:    &storage.Client{HTTP: http.DefaultClient, RetryPause: time.Second},
		ScratchDir: scratch,
		WorkerID:   "e2e",
		Slots:      1,
		Metrics:    &metrics.Metrics{},
		Log:        slog.New(slog.NewJSONHandler(io.Discard, nil)),
		Convert:    sandbox.Convert,
	}
	runner.Run(t.Context(), gateway.Message{TaskID: "e2e", Attempt: 1, Token: fake.Token})
	if err := os.Remove(scratch); err != nil {
		t.Error("scratch folder was not wiped:", err)
	}
	expectNoProcesses(t)

	report := server.Report(t)
	if report == nil {
		return "none"
	}
	outcome := report.Outcome
	if report.ErrorCode != nil {
		outcome += " " + *report.ErrorCode
	}
	return outcome
}

func detail(server *fake.Server, t testing.TB) string {
	if report := server.Report(t); report != nil && report.Detail != nil {
		return *report.Detail
	}
	return ""
}

func expect(t *testing.T, input []byte, from, to, want string, change func(*gateway.Task)) *fake.Server {
	t.Helper()
	outcome, server := convert(t, input, from, to, change)
	if outcome != want {
		t.Errorf("%s to %s: got %q, want %q\n%s", from, to, outcome, want, detail(server, t))
	}
	return server
}

// Nothing but this test may be left in the container.
func expectNoProcesses(t testing.TB) {
	for try := 0; ; try++ {
		var left []string
		names, _ := filepath.Glob("/proc/[0-9]*/comm")
		for _, name := range names {
			// The shell or init that started the container.
			if name == "/proc/1/comm" {
				continue
			}
			comm, _ := os.ReadFile(name)
			if text := strings.TrimSpace(string(comm)); text != "" && text != "e2e.test" {
				left = append(left, text)
			}
		}
		if len(left) == 0 {
			return
		}
		if try == 20 {
			t.Error("processes left behind:", left)
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestMain(m *testing.M) {
	if err := sandbox.AdoptOrphans(); err != nil {
		panic(err)
	}
	os.Exit(m.Run())
}

func TestPairs(t *testing.T) {
	for _, p := range pairs(t) {
		t.Run(p.From+"-"+p.To, func(t *testing.T) {
			start := time.Now()
			server := expect(t, fixture(t, p.From+"."+p.From), p.From, p.To, "completed", nil)
			if report := server.Report(t); report != nil {
				t.Logf("wall %d ms, cpu %d ms, %d bytes", time.Since(start).Milliseconds(), report.CPUMillis, len(server.Result()))
			}
			name := filepath.Join(os.Getenv("OUT"), p.From+"-to."+p.To)
			if err := os.WriteFile(name, server.Result(), 0o644); err != nil {
				t.Error(err)
			}
		})
	}
}

// Each format gets a file of another kind.
func TestWrongType(t *testing.T) {
	seen := map[string]bool{}
	for _, p := range pairs(t) {
		if seen[p.From] {
			continue
		}
		seen[p.From] = true
		other := "png.png"
		if p.From == "png" {
			other = "gif.gif"
		}
		expect(t, fixture(t, other), p.From, p.To, "invalid invalid_input", nil)
		// An empty text or TOML file is a valid one.
		if !slices.Contains([]string{"md", "html", "rst", "org", "tex", "toml"}, p.From) {
			expect(t, nil, p.From, p.To, "invalid invalid_input", nil)
		}
	}
}

// The first half of a file must end as a verdict and never hang or crash the worker. Media
// and text still hold something useful then.
func TestDamaged(t *testing.T) {
	seen := map[string]bool{}
	for _, p := range pairs(t) {
		if seen[p.From] {
			continue
		}
		seen[p.From] = true
		whole := fixture(t, p.From+"."+p.From)
		outcome, server := convert(t, whole[:len(whole)/2], p.From, p.To, nil)
		t.Logf("%s to %s, first half: %s", p.From, p.To, outcome)
		if outcome != "completed" && outcome != "invalid invalid_input" {
			t.Errorf("%s to %s: %s\n%s", p.From, p.To, outcome, detail(server, t))
		}
	}
}

// TestMeasure converts the files named measure-*.FORMAT to every format in MEASURE_TO.
func TestMeasure(t *testing.T) {
	targets := strings.Fields(os.Getenv("MEASURE_TO"))
	if len(targets) == 0 {
		t.Skip("MEASURE_TO is not set")
	}
	names, err := filepath.Glob(filepath.Join(os.Getenv("FIXTURES"), "measure-*"))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		from := strings.TrimPrefix(filepath.Ext(name), ".")
		for _, to := range targets {
			if !slices.Contains(pairs(t), pair{family, from, to}) {
				continue
			}
			start := time.Now()
			server := expect(t, fixture(t, filepath.Base(name)), from, to, "completed", nil)
			t.Logf("MEASURE %s to %s: %.1f MB in, %.1f MB out, wall %.2f s, cpu %.2f s", filepath.Base(name), to,
				float64(len(server.Input))/1e6, float64(len(server.Result()))/1e6,
				time.Since(start).Seconds(), float64(server.Report(t).CPUMillis)/1000)
		}
	}
}
