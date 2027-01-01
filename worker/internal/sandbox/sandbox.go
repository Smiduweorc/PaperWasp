// Package sandbox runs one conversion with bubblewrap: no network, a read-only system, one
// writable folder, no environment, and limits on time, memory, disk and processes.
package sandbox

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/unix"

	"paperwasp/worker/internal/convert"
)

const (
	// Helper is this program inside the image. The sandbox sees /usr, so it can start it.
	Helper = "/usr/local/bin/paperwasp-worker"

	detailMax = 4000
	// How long the output pipes may stay open after bwrap is gone.
	pipeWait = 10 * time.Second
	// Shared memory for programs that insist on it.
	sharedMemoryBytes = 64 << 20

	// Go ends the helper with this code when it cannot get memory, and says so first, before
	// pages of stack traces.
	goFatal = 2
)

// Reason says why the supervisor stopped a converter.
type Reason string

// These are also the error codes of the worker protocol.
const (
	NotStopped     Reason = ""
	Timeout        Reason = "timeout"
	OutOfMemory    Reason = "out_of_memory"
	OutputTooLarge Reason = "output_too_large"
)

// Run describes one conversion.
type Run struct {
	// Input is mounted read-only. Work is the only place the converter can write to.
	Input string
	Work  string
	Job   convert.Job

	Seconds int
	// OnProgress gets 0 to 100, from another goroutine.
	OnProgress func(percent int)
}

// Result is what the supervisor knows afterwards. Everything but Reason, ExitCode and
// CPUMillis was written by the converter and is not to be trusted.
type Result struct {
	Reason    Reason
	ExitCode  int
	Detail    string
	CPUMillis int64
}

// Convert runs the converter and returns when every process of it is gone. The error is for
// a sandbox that could not start or a cancelled context, whose cause it returns.
func Convert(ctx context.Context, run Run) (Result, error) {
	encoded, err := json.Marshal(run.Job)
	if err != nil {
		return Result{}, fmt.Errorf("encode job: %w", err)
	}
	mounts := []string{
		"--ro-bind", run.Input, convert.InputPath(run.Job.From),
		"--bind", run.Work, convert.WorkDir,
		"--chdir", convert.WorkDir,
	}
	return start(ctx, run, mounts, encoded, Helper, "convert")
}

// Where a search finds its files.
const (
	SearchPath = "/input"
	RulesPath  = "/rules"
)

// Search describes one look through a file that does not convert it.
type Search struct {
	Input, Rules, Work string
	Seconds            int
	MemoryBytes        int64
}

// Program runs a program of the image over the input, inside the same walls as a converter.
func Program(ctx context.Context, search Search, program ...string) (Result, error) {
	mounts := []string{
		"--ro-bind", search.Input, SearchPath,
		"--ro-bind", search.Rules, RulesPath,
		"--bind", search.Work, convert.WorkDir,
		"--chdir", convert.WorkDir,
		"--setenv", "HOME", convert.WorkDir,
	}
	run := Run{Work: search.Work, Seconds: search.Seconds, Job: convert.Job{MemoryBytes: search.MemoryBytes}}
	return start(ctx, run, mounts, nil, program...)
}

func start(ctx context.Context, run Run, mounts []string, stdin []byte, program ...string) (Result, error) {
	filterFile, err := filterPipe()
	if err != nil {
		return Result{}, err
	}
	defer filterFile.Close()
	progressRead, progressWrite, err := os.Pipe()
	if err != nil {
		return Result{}, fmt.Errorf("progress pipe: %w", err)
	}
	defer progressRead.Close()
	defer progressWrite.Close()

	infoRead, infoWrite, err := os.Pipe()
	if err != nil {
		return Result{}, fmt.Errorf("info pipe: %w", err)
	}
	defer infoRead.Close()
	defer infoWrite.Close()

	timeContext, cancel := context.WithTimeout(ctx, time.Duration(run.Seconds)*time.Second)
	defer cancel()

	var output tail
	command := exec.CommandContext(timeContext, "/usr/bin/bwrap", arguments(mounts, program)...)
	command.Env = []string{}
	command.Stdin = bytes.NewReader(stdin)
	command.Stdout, command.Stderr = &output, &output
	command.ExtraFiles = []*os.File{filterFile, progressWrite, infoWrite}
	command.WaitDelay = pipeWait
	if err := command.Start(); err != nil {
		return Result{}, fmt.Errorf("start bwrap: %w", err)
	}
	// The reader below ends when the last process holding the other end is gone.
	progressWrite.Close()
	infoWrite.Close()

	watch := newWatch(command.Process.Pid, run, cancel)
	var background sync.WaitGroup
	background.Go(func() { watch.loop(timeContext) })
	background.Go(func() { readProgress(progressRead, run.OnProgress) })

	waitErr := command.Wait()
	timedOut := errors.Is(timeContext.Err(), context.DeadlineExceeded)
	cancel()
	progressRead.SetReadDeadline(time.Now().Add(pipeWait))
	background.Wait()
	insideMillis, err := reap(infoRead)
	if err != nil {
		return Result{}, err
	}

	if ctx.Err() != nil {
		return Result{}, context.Cause(ctx)
	}
	return judge(command.ProcessState.ExitCode(), waitErr, timedOut, watch, insideMillis, &output)
}

// judge decides why the program ended, once nothing of it runs any more.
func judge(code int, waitErr error, timedOut bool, watch *watch, insideMillis int64, output *tail) (Result, error) {
	result := Result{
		Reason:    watch.reason,
		ExitCode:  code,
		Detail:    output.text(),
		CPUMillis: max(watch.cpuMillis, insideMillis),
	}
	if result.Reason == NotStopped && timedOut {
		result.Reason = Timeout
	}
	if result.Reason == NotStopped && result.ExitCode == goFatal && bytes.Contains(output.first, []byte("memory")) {
		result.Reason, result.Detail = OutOfMemory, "The program that reads data files ran out of memory."
	}
	var exitErr *exec.ExitError
	if waitErr != nil && !errors.As(waitErr, &exitErr) && result.Reason == NotStopped {
		return result, fmt.Errorf("wait for bwrap: %w", waitErr)
	}
	return result, nil
}

func arguments(mounts, program []string) []string {
	// ExtraFiles start at 3. Number 4 is for progress and stays open in the converter.
	const filterFD, infoFD = "3", "5"
	args := []string{
		"--unshare-user", "--disable-userns", "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts",
		// gVisor has no cgroup namespaces. It also shows no host cgroups.
		"--unshare-cgroup-try",
		"--die-with-parent", "--new-session", "--clearenv",
		"--seccomp", filterFD, "--info-fd", infoFD,
		"--ro-bind", "/usr", "/usr",
		"--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
	}
	// What programs in the images read outside /usr. None of it is secret.
	for _, path := range []string{
		"/etc/ld.so.cache", "/etc/passwd", "/etc/fonts", "/etc/libreoffice", "/etc/alternatives", "/var/cache/fontconfig",
	} {
		args = append(args, "--ro-bind-try", path, path)
	}
	args = append(args,
		"--proc", "/proc", "--dev", "/dev",
		"--size", strconv.Itoa(sharedMemoryBytes), "--tmpfs", "/dev/shm",
		"--remount-ro", "/dev",
		// LibreOffice puts its socket into /tmp, whatever TMPDIR says.
		"--symlink", strings.TrimPrefix(convert.TempDir, "/"), "/tmp",
	)
	args = append(args, mounts...)
	args = append(args,
		"--remount-ro", "/",
		"--setenv", "PATH", "/usr/bin",
		"--setenv", "LANG", "C.UTF-8",
		"--",
	)
	return append(args, program...)
}

// AdoptOrphans makes this process the parent of what bwrap leaves behind. Call it once, at
// start. [Convert] needs it unless the process is number 1 of its container.
func AdoptOrphans() error {
	return unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
}

// reap waits for the first process of the PID namespace. bwrap exits before it, so it ends up
// as a child of this process. When it is gone, the kernel has ended all others in there. It
// returns their CPU time.
func reap(info *os.File) (cpuMillis int64, err error) {
	info.SetReadDeadline(time.Now().Add(pipeWait))
	var started struct {
		ChildPID int `json:"child-pid"`
	}
	// bwrap writes this before it starts anything. Without it, there was no namespace.
	if err := json.NewDecoder(info).Decode(&started); err != nil || started.ChildPID < 2 {
		return 0, nil
	}

	unix.Kill(started.ChildPID, unix.SIGKILL)
	for deadline := time.Now().Add(pipeWait); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		var usage unix.Rusage
		pid, err := unix.Wait4(started.ChildPID, nil, unix.WNOHANG, &usage)
		if pid == started.ChildPID {
			return (usage.Utime.Nano() + usage.Stime.Nano()) / int64(time.Millisecond), nil
		}
		// bwrap itself waited for it.
		if err == unix.ECHILD {
			return 0, nil
		}
	}
	return 0, errors.New("the sandbox did not end")
}

func filterPipe() (*os.File, error) {
	program, err := filter()
	if err != nil {
		return nil, err
	}
	read, write, err := os.Pipe()
	if err != nil {
		return nil, fmt.Errorf("seccomp pipe: %w", err)
	}
	defer write.Close()
	// Far below the 64 KiB that a pipe holds, so this cannot block.
	if _, err := write.Write(program); err != nil {
		read.Close()
		return nil, fmt.Errorf("seccomp pipe: %w", err)
	}
	return read, nil
}

// readProgress takes one percentage per line and ignores anything else.
func readProgress(source io.Reader, report func(int)) {
	lines := bufio.NewScanner(source)
	for lines.Scan() {
		if percent, err := strconv.Atoi(lines.Text()); err == nil && percent >= 0 && percent <= 100 && report != nil {
			report(percent)
		}
	}
	// A line over the scanner's limit stops the loop. The converter must not block on a full pipe.
	io.Copy(io.Discard, source)
}

// tail keeps the end of what is written to it, and the start of the first write.
type tail struct {
	mu    sync.Mutex
	kept  []byte
	first []byte
}

// UTF-8 needs at most 4 bytes for a character.
const tailBytesMax = 4 * detailMax

func (t *tail) Write(data []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.first == nil {
		t.first = bytes.Clone(data[:min(len(data), 1024)])
	}
	t.kept = append(t.kept, data[max(0, len(data)-tailBytesMax):]...)
	if len(t.kept) > 2*tailBytesMax {
		t.kept = append([]byte(nil), t.kept[len(t.kept)-tailBytesMax:]...)
	}
	return len(data), nil
}

// text returns at most 4,000 characters, without control characters: an operator reads this
// in a terminal or a browser.
func (t *tail) text() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	clean := strings.Map(func(char rune) rune {
		if char == '\n' || char == '\t' {
			return char
		}
		if char < ' ' || (char >= 0x7f && char < 0xa0) {
			return -1
		}
		return char
	}, strings.ToValidUTF8(string(t.kept), "?"))

	// JavaScript, which checks the length, counts characters above U+FFFF as two.
	units := 0
	for index := len(clean); index > 0; {
		char, size := utf8.DecodeLastRuneInString(clean[:index])
		units += len(string(char)) / 4
		units++
		if units > detailMax {
			return clean[index:]
		}
		index -= size
	}
	return clean
}

// Setup errors of the kernel, such as a missing seccomp permission, come back as bwrap's own
// exit code and text, so they are found by running it once.
func probe(ctx context.Context) error {
	result, err := start(ctx, Run{Seconds: 30}, []string{"--dir", convert.WorkDir}, nil, Helper, "probe")
	if err != nil {
		return err
	}
	if result.Reason != NotStopped || result.ExitCode != 0 {
		return fmt.Errorf("exit code %d: %s", result.ExitCode, strings.TrimSpace(result.Detail))
	}
	return nil
}
