// Package task takes one task from claim to finish.
package task

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"paperwasp/worker/internal/convert"
	"paperwasp/worker/internal/gateway"
	"paperwasp/worker/internal/metrics"
	"paperwasp/worker/internal/sandbox"
	"paperwasp/worker/internal/scan"
	"paperwasp/worker/internal/storage"
)

// Decision is what happens to the message.
type Decision int

const (
	// Acknowledge removes the message.
	Acknowledge Decision = iota
	// Requeue gives it to any worker again, without counting against the delivery limit.
	Requeue
	// Reject sends it to the dead-letter exchange, where the Dispatcher ends the task.
	Reject
)

var (
	// ErrDraining is the cause to cancel the context with when the worker must stop now.
	ErrDraining = errors.New("the worker is stopping")

	errCancelled = errors.New("the user cancelled")
)

const (
	heartbeatRetryPause = 5 * time.Second
	heartbeatFailedMax  = 15 * time.Minute
)

// Scanner is clamd, or a stand-in in tests.
type Scanner interface {
	// File returns nil only for a file that was fully read and found clean.
	File(ctx context.Context, file io.ReaderAt, size, pieceBytes int64) error
	Version(ctx context.Context) (string, error)
}

// Searcher looks through a whole file of any size for known patterns.
type Searcher interface {
	File(ctx context.Context, path, work string, size int64) error
}

// Runner is safe for concurrent use.
type Runner struct {
	Gateway *gateway.Client
	Storage *storage.Client
	// Scanner is nil when the operator switched scanning off.
	Scanner Scanner
	// Searcher sees files as a whole that Scanner only sees in pieces.
	Searcher Searcher
	// SearchAll is set when the operator added rules, which apply to every file.
	SearchAll  bool
	ScratchDir string
	WorkerID   string
	Slots      int
	Metrics    *metrics.Metrics
	Log        *slog.Logger
	Convert    func(context.Context, sandbox.Run) (sandbox.Result, error)
}

// result is what gets reported. An empty errorCode means success.
type result struct {
	outcome   string
	errorCode string
	detail    string
	parts     []gateway.Part
	cpuMillis int64
	// scan names what found the input clean. Empty means that nothing looked at it.
	scan string
}

func failed(errorCode, detail string) result {
	return result{outcome: "failed", errorCode: errorCode, detail: detail}
}

// Run handles one message and returns when nothing of the task is left on this machine.
func (r *Runner) Run(ctx context.Context, message gateway.Message) Decision {
	log := r.Log.With("taskId", message.TaskID, "attempt", message.Attempt)
	r.Metrics.Running.Add(1)
	defer r.Metrics.Running.Add(-1)

	claimed, err := r.Gateway.Claim(ctx, message, r.WorkerID)
	if err != nil {
		return r.settle(log, "claim", err, result{})
	}
	log.Info("claimed", "from", claimed.Input.Format, "to", claimed.Target, "inputBytes", claimed.Input.Size)

	// Work stops on cancel or a lost lease. Reporting goes on until the worker itself stops.
	reportContext, stopReport := context.WithCancelCause(ctx)
	defer stopReport(nil)
	workContext, stopWork := context.WithCancelCause(reportContext)
	defer stopWork(nil)
	var progress atomic.Int32
	go r.heartbeats(reportContext, message, claimed, &progress, stopWork, stopReport)

	done := r.work(workContext, message, claimed, &progress)
	switch cause := context.Cause(workContext); {
	case errors.Is(cause, errCancelled):
		done = result{outcome: "failed", cpuMillis: done.cpuMillis}
	case cause != nil:
		return r.settle(log, "work", cause, done)
	}

	err = r.Gateway.Finish(reportContext, message, report(claimed.Lease, done))
	if errors.Is(err, gateway.ErrRefused) || errors.Is(err, gateway.ErrTooLarge) {
		log.Error("result refused", "outcome", done.outcome, "error", err)
		done = failed("converter_failed", "The gateway refused the worker's report.")
		err = r.Gateway.Finish(reportContext, message, report(claimed.Lease, done))
	}
	return r.settle(log, "finish", err, done)
}

func report(lease string, done result) gateway.Report {
	body := gateway.Report{Lease: lease, Outcome: done.outcome, Parts: done.parts, CPUMillis: done.cpuMillis}
	if body.Parts == nil {
		body.Parts = []gateway.Part{}
	}
	if done.errorCode != "" {
		body.ErrorCode = &done.errorCode
	}
	if done.scan != "" {
		body.Scan = &done.scan
	}
	if done.detail != "" {
		body.Detail = &done.detail
	}
	return body
}

func (r *Runner) settle(log *slog.Logger, step string, err error, done result) Decision {
	outcome, decision := done.outcome, Acknowledge
	switch {
	case err == nil:
	case errors.Is(err, gateway.ErrLost):
		outcome = "lost"
	case errors.Is(err, ErrDraining), errors.Is(err, gateway.ErrUnavailable):
		outcome, decision = "requeued", Requeue
	default:
		outcome, decision = "rejected", Reject
	}

	r.Metrics.Finished(outcome, done.errorCode, done.cpuMillis)
	if err != nil {
		log.Warn("not reported", "step", step, "outcome", outcome, "error", err)
	} else {
		log.Info("finished", "outcome", outcome, "errorCode", done.errorCode, "cpuMillis", done.cpuMillis)
	}
	return decision
}

func (r *Runner) heartbeats(ctx context.Context, message gateway.Message, claimed gateway.Task, progress *atomic.Int32, stopWork, stopReport context.CancelCauseFunc) {
	regular := time.Duration(claimed.HeartbeatSeconds) * time.Second
	pause := regular
	lastAnswer := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(pause):
		}

		cancelled, err := r.Gateway.Heartbeat(ctx, message, claimed.Lease, int(progress.Load()))
		switch {
		case err == nil:
			lastAnswer, pause = time.Now(), regular
			if cancelled {
				stopWork(errCancelled)
			}
		case errors.Is(err, gateway.ErrUnavailable) && time.Since(lastAnswer) < heartbeatFailedMax:
			pause = min(regular, heartbeatRetryPause)
		// Finish may have just ended the lease, and then its own answer decides.
		case errors.Is(err, gateway.ErrLost):
			stopWork(err)
			return
		default:
			stopWork(err)
			stopReport(err)
			return
		}
	}
}

func (r *Runner) work(ctx context.Context, message gateway.Message, claimed gateway.Task, progress *atomic.Int32) result {
	if !convert.Supported(claimed.Input.Format, claimed.Target) {
		return failed("converter_failed", "This worker does not know the conversion.")
	}
	scratch, err := os.MkdirTemp(r.ScratchDir, scratchPrefix)
	if err != nil {
		return failed("storage_failed", "Could not make a scratch folder.")
	}
	defer r.wipe(scratch)

	input := filepath.Join(scratch, "input")
	start := time.Now()
	if err := r.Storage.Download(ctx, claimed.Input.URL, input, claimed.Input.Size); err != nil {
		return failed("storage_failed", "Download: "+err.Error())
	}
	r.Metrics.Downloaded(claimed.Input.Size)
	r.Metrics.Stage("download", start)
	progress.Store(5)

	scanned, stop := r.scan(ctx, scratch, input, claimed.Input.Size, claimed.Scan)
	if stop {
		return scanned
	}
	progress.Store(10)

	output, done, stop := r.convert(ctx, scratch, input, claimed, progress)
	if !stop {
		defer output.Close()
		done = r.upload(ctx, message, claimed, output, done, progress)
	}
	done.scan = scanned.scan
	return done
}

// scan returns what found the input clean, or stop and what to report. The gateway refuses a
// result without a finding when scanning is on, so a mistake here cannot let a file through.
func (r *Runner) scan(ctx context.Context, scratch, path string, size int64, rules gateway.Scan) (done result, stop bool) {
	if !rules.Enabled {
		return result{}, false
	}
	if r.Scanner == nil {
		return failed("scan_failed", "Scanning is on, but this worker runs with SCAN=off."), true
	}
	defer r.Metrics.Stage("scan", time.Now())
	verdict, inPieces, err := r.scanForViruses(ctx, path, size, rules)
	if err != nil {
		return refused(err), true
	}
	if r.Searcher == nil || rules.Patterns == "off" || rules.Patterns != "all" && !r.SearchAll && !inPieces {
		return result{scan: verdict}, false
	}

	work := filepath.Join(scratch, "search")
	if err := os.Mkdir(work, 0o700); err != nil {
		return failed("storage_failed", "Could not make a scratch folder."), true
	}
	if err := r.Searcher.File(ctx, path, work, size); err != nil {
		return refused(err), true
	}
	return result{scan: verdict + "; YARA-X, whole"}, false
}

func (r *Runner) scanForViruses(ctx context.Context, path string, size int64, rules gateway.Scan) (verdict string, inPieces bool, err error) {
	file, err := os.Open(path)
	if err != nil {
		return "", false, fmt.Errorf("%w: could not open the input", scan.ErrFailed)
	}
	defer file.Close()
	version, err := r.Scanner.Version(ctx)
	if err != nil {
		return "", false, fmt.Errorf("%w: the scanner does not answer", scan.ErrFailed)
	}

	var pieceBytes int64
	if rules.PieceBytes != nil {
		pieceBytes = *rules.PieceBytes
	}
	err = r.Scanner.File(ctx, file, size, pieceBytes)
	if errors.Is(err, scan.ErrTooLarge) && size > scan.WholeBytesMax && rules.AcceptUnscannable {
		return "Too large for ClamAV, accepted by the settings", true, nil
	}
	if inPieces = pieceBytes > 0 && size > pieceBytes; inPieces {
		version += ", in pieces"
	}
	return version, inPieces, err
}

func refused(err error) result {
	if errors.Is(err, scan.ErrInfected) {
		return result{outcome: "infected", errorCode: "infected", detail: err.Error()}
	}
	return failed("scan_failed", err.Error())
}

// convert returns the opened result, or stop and what to report.
func (r *Runner) convert(ctx context.Context, scratch, input string, claimed gateway.Task, progress *atomic.Int32) (output *os.File, done result, stop bool) {
	defer r.Metrics.Stage("convert", time.Now())
	work := filepath.Join(scratch, "work")
	if err := os.Mkdir(work, 0o700); err != nil {
		return nil, failed("storage_failed", "Could not make a scratch folder."), true
	}
	threads := max(1, runtime.GOMAXPROCS(0)/r.Slots)

	ran, err := r.Convert(ctx, sandbox.Run{
		Input:   input,
		Work:    work,
		Seconds: claimed.Limits.Seconds,
		Job: convert.Job{
			From:        claimed.Input.Format,
			To:          claimed.Target,
			Options:     claimed.Options,
			MemoryBytes: claimed.Limits.MemoryBytes,
			OutputBytes: claimed.Limits.OutputBytes,
			CPUSeconds:  claimed.Limits.Seconds * threads,
			Threads:     threads,
		},
		OnProgress: func(percent int) { progress.Store(int32(10 + percent*80/100)) },
	})
	if err != nil {
		return nil, failed("converter_failed", err.Error()), true
	}
	if done := judge(ran); done.errorCode != "" {
		return nil, done, true
	}
	progress.Store(90)

	output, err = openResult(filepath.Join(work, convert.OutputName))
	if err != nil {
		return nil, withCPU(failed("converter_failed", err.Error()), ran), true
	}
	return output, result{outcome: "completed", cpuMillis: ran.CPUMillis}, false
}

func withCPU(done result, ran sandbox.Result) result {
	done.cpuMillis = ran.CPUMillis
	return done
}

// judge maps how the converter ended to the protocol's outcomes.
func judge(ran sandbox.Result) result {
	if ran.Reason != sandbox.NotStopped {
		return withCPU(failed(string(ran.Reason), ran.Detail), ran)
	}
	switch ran.ExitCode {
	case 0:
		return result{}
	case convert.ExitInvalid:
		return withCPU(result{outcome: "invalid", errorCode: "invalid_input", detail: ran.Detail}, ran)
	case convert.ExitEncrypted:
		return withCPU(result{outcome: "invalid", errorCode: "encrypted_input", detail: ran.Detail}, ran)
	case convert.ExitOutputTooLarge:
		return withCPU(failed("output_too_large", ran.Detail), ran)
	case convert.ExitOutOfMemory:
		return withCPU(failed("out_of_memory", ran.Detail), ran)
	default:
		return withCPU(failed("converter_failed", ran.Detail), ran)
	}
}

// openResult refuses anything but a plain file. A hostile converter could leave a link to
// one of the supervisor's own files, or a pipe that blocks.
func openResult(path string) (*os.File, error) {
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, errors.New("the converter left no result")
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		file.Close()
		return nil, errors.New("the result is not a file")
	}
	return file, nil
}

func (r *Runner) upload(ctx context.Context, message gateway.Message, claimed gateway.Task, output *os.File, done result, progress *atomic.Int32) result {
	defer r.Metrics.Stage("upload", time.Now())
	stopped := func(errorCode, detail string) result {
		problem := failed(errorCode, detail)
		problem.cpuMillis = done.cpuMillis
		return problem
	}

	info, err := output.Stat()
	if err != nil {
		return stopped("storage_failed", "Could not read the result.")
	}
	if info.Size() > claimed.Limits.OutputBytes {
		return stopped("output_too_large", fmt.Sprintf("The result has %d bytes.", info.Size()))
	}
	upload, err := r.Gateway.Output(ctx, message, claimed.Lease, info.Size())
	if errors.Is(err, gateway.ErrTooLarge) {
		return stopped("output_too_large", err.Error())
	}
	if err != nil {
		return stopped("storage_failed", err.Error())
	}

	sent := int64(0)
	done.parts, err = r.Storage.Upload(ctx, output, info.Size(), upload, func(bytes int64) {
		sent += bytes
		r.Metrics.Uploaded(bytes)
		progress.Store(int32(90 + 10*sent/max(1, info.Size())))
	})
	if err != nil {
		return stopped("storage_failed", "Upload: "+err.Error())
	}
	return done
}

const scratchPrefix = "task-"

// wipe deletes a scratch folder. The converter owns what is in it and may have locked folders.
func (r *Runner) wipe(path string) {
	if err := os.RemoveAll(path); err == nil {
		return
	}
	filepath.WalkDir(path, func(entry string, info os.DirEntry, err error) error {
		if info != nil && info.IsDir() {
			os.Chmod(entry, 0o700)
		}
		return nil
	})
	if err := os.RemoveAll(path); err != nil {
		r.Log.Error("scratch folder not deleted", "error", err)
	}
}

// PrepareScratch claims the scratch folder for this process and deletes what a killed worker
// left there. The caller keeps the returned file open.
func (r *Runner) PrepareScratch() (*os.File, error) {
	lock, err := os.OpenFile(filepath.Join(r.ScratchDir, "lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("scratch folder: %w", err)
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, fmt.Errorf("another worker uses this scratch folder: %w", err)
	}
	entries, err := os.ReadDir(r.ScratchDir)
	if err != nil {
		lock.Close()
		return nil, fmt.Errorf("scratch folder: %w", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), scratchPrefix) {
			r.wipe(filepath.Join(r.ScratchDir, entry.Name()))
		}
	}
	return lock, nil
}
