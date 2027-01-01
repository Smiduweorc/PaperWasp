package sandbox

import (
	"bytes"
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

const (
	watchPause = 200 * time.Millisecond
	// Walking the work folder costs more than reading /proc.
	diskEvery = 5
	// LibreOffice and Calibre write some hundred profile files.
	filesMax     = 20_000
	processesMax = 128
	// The kernel reports CPU time in hundredths of a second on every architecture Go supports.
	clockTickMillis = 10
)

// watch stops a converter that is over the memory, disk or process limit as a whole. The
// kernel limits set in convert.Limit work per process, so they cannot see the sum.
type watch struct {
	root        int
	work        string
	memoryBytes int64
	diskBytes   int64
	stop        func()

	reason    Reason
	cpuMillis int64
}

func newWatch(root int, run Run, stop func()) *watch {
	return &watch{
		root:        root,
		work:        run.Work,
		memoryBytes: run.Job.MemoryBytes,
		// The result, plus pages before they are zipped, plus a program's own files.
		diskBytes: 2*run.Job.OutputBytes + 512<<20,
		stop:      stop,
	}
}

func (w *watch) loop(ctx context.Context) {
	if w.memoryBytes == 0 {
		return
	}
	ticker := time.NewTicker(watchPause)
	defer ticker.Stop()

	for round := 1; ; round++ {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}

		memory, processes := w.processes()
		switch {
		case memory > w.memoryBytes, processes > processesMax:
			w.reason = OutOfMemory
		case round%diskEvery == 0 && w.overDisk():
			w.reason = OutputTooLarge
		default:
			continue
		}
		w.stop()
		return
	}
}

type process struct {
	parent    int
	cpuMillis int64
	memory    int64
}

// processes adds up everything that descends from bwrap. Processes in its PID namespace
// cannot leave the tree: orphans go to the namespace's own first process.
func (w *watch) processes() (memory int64, count int) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return 0, 0
	}
	all := map[int]process{}
	for _, entry := range entries {
		if pid, err := strconv.Atoi(entry.Name()); err == nil {
			if found, ok := readProcess(pid); ok {
				all[pid] = found
			}
		}
	}

	var cpuMillis int64
	for pid, found := range all {
		if descends(all, pid, w.root) {
			memory += found.memory
			cpuMillis += found.cpuMillis
			count++
		}
	}
	// Time of a finished child moves to its parent, so the sum only dips if a process was
	// killed without being waited for.
	w.cpuMillis = max(w.cpuMillis, cpuMillis)
	if memory > w.memoryBytes {
		memory = 0
		for pid, found := range all {
			if descends(all, pid, w.root) {
				memory += anonymous(pid, found.memory)
			}
		}
	}
	return memory, count
}

// anonymous reads the exact figure. It is slow, so it only confirms that a limit is passed:
// gVisor reports no shared pages in statm, and Chromium maps the same files many times.
func anonymous(pid int, fallback int64) int64 {
	// A process can hide this file from others, and then the higher figure counts.
	content, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "smaps"))
	if err != nil || len(content) == 0 {
		return fallback
	}
	var kilobytes int64
	for line := range bytes.Lines(content) {
		if value, found := bytes.CutPrefix(line, []byte("Anonymous:")); found {
			number, _, _ := bytes.Cut(bytes.TrimSpace(value), []byte(" "))
			count, _ := strconv.ParseInt(string(number), 10, 64)
			kilobytes += count
		}
	}
	return kilobytes * 1024
}

func descends(all map[int]process, pid, root int) bool {
	for range len(all) {
		if pid == root {
			return true
		}
		current, known := all[pid]
		if !known {
			return false
		}
		pid = current.parent
	}
	return false
}

func readProcess(pid int) (process, bool) {
	folder := filepath.Join("/proc", strconv.Itoa(pid))
	stat, err := os.ReadFile(filepath.Join(folder, "stat"))
	if err != nil {
		return process{}, false
	}
	// The program name is in brackets and may hold spaces and brackets itself.
	_, rest, found := bytes.Cut(stat[max(0, bytes.LastIndexByte(stat, ')')):], []byte(") "))
	fields := bytes.Fields(rest)
	if !found || len(fields) < 15 {
		return process{}, false
	}
	number := func(field []byte) int64 {
		value, _ := strconv.ParseInt(string(field), 10, 64)
		return value
	}
	// proc_pid_stat(5) counts from 1 and starts with the PID and name: field 4 is here 1.
	ticks := number(fields[11]) + number(fields[12]) + number(fields[13]) + number(fields[14])
	result := process{parent: int(number(fields[1])), cpuMillis: ticks * clockTickMillis}

	// Pages of files, the shared column, can be dropped by the kernel and do not count.
	if statm, err := os.ReadFile(filepath.Join(folder, "statm")); err == nil {
		if pages := bytes.Fields(statm); len(pages) > 2 {
			result.memory = max(0, number(pages[1])-number(pages[2])) * int64(os.Getpagesize())
		}
	}
	return result, true
}

func (w *watch) overDisk() bool {
	var files, used int64
	filepath.WalkDir(w.work, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return nil
		}
		files++
		if stat, ok := info.Sys().(*syscall.Stat_t); ok {
			const blockBytes = 512
			used += stat.Blocks * blockBytes
		}
		if files > filesMax || used > w.diskBytes {
			return fs.SkipAll
		}
		return nil
	})
	return files > filesMax || used > w.diskBytes
}
