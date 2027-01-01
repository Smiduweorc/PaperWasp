//go:build e2e

package sandbox

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"paperwasp/worker/internal/convert"
)

func TestMain(m *testing.M) {
	if err := AdoptOrphans(); err != nil {
		panic(err)
	}
	os.Exit(m.Run())
}

// attack runs a shell script in place of the converter, as an exploited one could.
func attack(t *testing.T, script string, job convert.Job, seconds int) Result {
	t.Helper()
	scratch, err := os.MkdirTemp("/scratch", "attack-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(scratch) })
	work := filepath.Join(scratch, "work")
	if err := os.MkdirAll(filepath.Join(work, "tmp"), 0o700); err != nil {
		t.Fatal(err)
	}
	result, err := start(context.Background(), Run{Work: work, Job: job, Seconds: seconds},
		[]string{"--bind", work, convert.WorkDir, "--chdir", convert.WorkDir}, nil, "/usr/bin/sh", "-c", script)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func TestWhatAnExploitSees(t *testing.T) {
	t.Setenv("AMQP_URL", "amqp://worker:SECRET@queue")
	secret := "/scratch/task-other"
	if err := os.WriteFile(secret, []byte("SECRET"), 0o644); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(secret)

	allowed := map[string]string{
		"other scratch folders": "cat " + secret,
		"list scratch":          "ls /scratch",
		"own environment":       "env | grep -q AMQP",
		"others' environment":   "cat /proc/*/environ | grep -aq SECRET",
		"supervisor's process":  "ls -d /proc/" + strconv.Itoa(os.Getpid()) + " | grep -v self && test " + strconv.Itoa(os.Getpid()) + " -gt 9",
		"host processes":        "test $(ls -d /proc/[0-9]* | wc -l) -gt 8",
		"network devices":       "tail -n +3 /proc/net/dev | grep -v lo:",
		"write to the system":   "touch /usr/bin/x || touch /etc/x || touch /x || touch /input/x || touch /dev/x",
		"new user namespace":    "unshare --user true",
		"new mount":             "mount -t tmpfs none /work/tmp",
		"kernel settings":       "echo 1 > /proc/sys/kernel/hostname || echo x > /proc/sysrq-trigger",
		"disks":                 "ls /dev | grep -E '^(sd|nvme|vd|mem|kmsg|kvm)'",
		"secrets of the image":  "ls /run /var/run /root /home /etc/shadow",
	}
	for name, script := range allowed {
		if result := attack(t, script, convert.Job{}, 10); result.ExitCode == 0 {
			t.Errorf("%s: worked: %s", name, result.Detail)
		}
	}
	if result := attack(t, "echo fine && test -w /work && test -r /usr/bin/env", convert.Job{}, 10); result.ExitCode != 0 {
		t.Errorf("the scripts themselves do not run: %+v", result)
	}
}

func TestLimitsOnTheWholeTree(t *testing.T) {
	job := convert.Job{MemoryBytes: 256 << 20, OutputBytes: 64 << 20}
	const hog = `perl -e '$x = "a" x 1.5e8; sleep 60'`
	cases := []struct {
		name, script string
		want         Reason
	}{
		{"time", "sleep 60", Timeout},
		{"time, ignoring signals", "trap '' TERM INT HUP; while :; do :; done", Timeout},
		{"time, in the background", "setsid sleep 60 & sleep 60", Timeout},
		{"memory of several processes", hog + " & " + hog + " & " + hog, OutOfMemory},
		{"disk", "while :; do head -c 100000000 /dev/zero > tmp/$(date +%N); done", OutputTooLarge},
		{"number of files", "mkdir tmp/a; cd tmp/a; seq 1 30000 | xargs touch; sleep 60", OutputTooLarge},
		{"number of processes", "for i in $(seq 1 200); do sleep 60 & done; wait", OutOfMemory},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			begin := time.Now()
			result := attack(t, c.script, job, 5)
			if result.Reason != c.want {
				t.Errorf("got %q, want %q: %s", result.Reason, c.want, result.Detail)
			}
			if took := time.Since(begin); took > 8*time.Second {
				t.Errorf("took %s", took)
			}
			if left := names(t); len(left) > 0 {
				t.Errorf("still running: %v", left)
			}
		})
	}
}

func TestOutputFlood(t *testing.T) {
	result := attack(t, "yes $(printf '\\033[31mred') | head -c 200000000; printf 'the end\\n'", convert.Job{}, 20)
	if len(result.Detail) > detailMax || !strings.HasSuffix(result.Detail, "the end\n") || strings.Contains(result.Detail, "\x1b") {
		t.Errorf("%d bytes, ending in %q", len(result.Detail), result.Detail[max(0, len(result.Detail)-30):])
	}
}

func names(t *testing.T) []string {
	t.Helper()
	var left []string
	files, _ := filepath.Glob("/proc/[0-9]*/comm")
	for _, file := range files {
		if file == "/proc/1/comm" {
			continue
		}
		content, _ := os.ReadFile(file)
		if name := strings.TrimSpace(string(content)); name != "" && !strings.HasSuffix(name, ".test") {
			left = append(left, name)
		}
	}
	return left
}
