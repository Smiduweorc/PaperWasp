package convert

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"syscall"
)

// tool runs a program with a list of arguments. There is no shell anywhere.
type tool struct {
	job  Job
	path string
	args []string
	env  []string
	// stdout gets the program's output. Nil sends it to the log.
	stdout io.Writer
	// extra is open in the program as file 3.
	extra *os.File
}

const outputKept = 64 << 10

// run returns errOutOfMemory or errOutputTooLarge if a limit stopped the program, and
// otherwise a [toolError].
func (t tool) run() error {
	log := &head{limit: outputKept}
	command := exec.Command(t.path, t.args...)
	command.Dir = TempDir
	command.Env = append([]string{
		"PATH=/usr/bin",
		"LANG=C.UTF-8",
		"HOME=" + TempDir,
		"TMPDIR=" + TempDir,
		"OMP_NUM_THREADS=" + strconv.Itoa(t.job.Threads),
	}, t.env...)
	command.Stderr = io.MultiWriter(os.Stderr, log)
	command.Stdout = command.Stderr
	if t.stdout != nil {
		command.Stdout = t.stdout
	}
	if t.extra != nil {
		command.ExtraFiles = []*os.File{t.extra}
	}

	err := command.Run()
	var exitErr *exec.ExitError
	if err != nil && !errors.As(err, &exitErr) {
		return fmt.Errorf("start %s: %w", t.path, err)
	}
	if err == nil {
		return nil
	}
	return t.classify(exitErr, log.kept)
}

func (t tool) classify(exitErr *exec.ExitError, output []byte) error {
	status := exitErr.Sys().(syscall.WaitStatus)
	signal := syscall.Signal(-1)
	if status.Signaled() {
		signal = status.Signal()
	}

	outOfMemory := [][]byte{
		[]byte("out of memory"), []byte("Out of memory"), []byte("Cannot allocate memory"), []byte("bad_alloc"),
		// A thread needs memory for its stack.
		[]byte("rror creating thread"),
		[]byte("unable to allocate"), []byte("MemoryError"), []byte("heap overflow"), []byte("heap exhausted"),
		[]byte("failed to map segment"), // the dynamic loader
	}
	// The second text is LibreOffice's own handler for SIGXFSZ, which is number 25.
	tooLarge := [][]byte{[]byte("File too large"), []byte("Fatal exception: Signal 25")}
	switch {
	case signal == syscall.SIGXFSZ, containsAny(output, tooLarge), t.hitFileLimit():
		return fmt.Errorf("%s: %w", t.path, errOutputTooLarge)
	// Nothing inside the sandbox sends SIGKILL, so it was the kernel's out-of-memory killer.
	case signal == syscall.SIGKILL:
		return fmt.Errorf("%s: killed: %w", t.path, errOutOfMemory)
	case containsAny(output, outOfMemory), signal >= 0 && t.nearMemoryLimit(exitErr):
		return fmt.Errorf("%s: %w", t.path, errOutOfMemory)
	}
	return &toolError{path: t.path, signal: signal, code: exitErr.ExitCode(), output: output}
}

// nearMemoryLimit covers programs that crash on a failed allocation without a word.
func (t tool) nearMemoryLimit(exitErr *exec.ExitError) bool {
	usage, ok := exitErr.SysUsage().(*syscall.Rusage)
	return ok && usage.Maxrss*1024 >= t.job.MemoryBytes*3/4
}

// hitFileLimit covers programs that ignore SIGXFSZ, such as Python: their file stops exactly
// at the limit.
func (t tool) hitFileLimit() bool {
	info, err := os.Lstat(outputPath)
	return err == nil && info.Size() >= t.job.OutputBytes
}

type toolError struct {
	path   string
	signal syscall.Signal
	code   int
	output []byte
}

func (e *toolError) Error() string {
	if e.signal >= 0 {
		return fmt.Sprintf("%s: stopped by signal %d", e.path, e.signal)
	}
	return fmt.Sprintf("%s: exit code %d", e.path, e.code)
}

// refused turns an ordinary error exit into errInvalid. The type was checked before, the
// arguments are ours, and nothing outside can fail, so what is left is a damaged input. A
// crash stays a failure and is tried again.
func refused(err error) error {
	var failure *toolError
	if errors.As(err, &failure) && failure.signal < 0 {
		return fmt.Errorf("%w: %w", errInvalid, err)
	}
	return err
}

func containsAny(output []byte, phrases [][]byte) bool {
	for _, phrase := range phrases {
		if bytes.Contains(output, phrase) {
			return true
		}
	}
	return false
}

// head keeps the first bytes, where programs name the cause.
type head struct {
	limit int
	kept  []byte
}

func (h *head) Write(data []byte) (int, error) {
	room := max(0, h.limit-len(h.kept))
	h.kept = append(h.kept, data[:min(room, len(data))]...)
	return len(data), nil
}
