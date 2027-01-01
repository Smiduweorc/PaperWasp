package sandbox

import (
	"os"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestIsGVisor(t *testing.T) {
	for version, want := range map[string]bool{
		"Linux version 4.19.0-gvisor #1 SMP Sun Jan 10 15:06:54 PST 2016":               true,
		"Linux version 6.12.0-amd64 (gvisor@build) (gcc 14.2.0) #1 SMP PREEMPT_DYNAMIC": false,
		"": false,
	} {
		if IsGVisor(version) != want {
			t.Errorf("%q: got %t", version, !want)
		}
	}
}

func TestDetailIsShortAndClean(t *testing.T) {
	var output tail
	output.Write([]byte("start\x1b[31m\x00\xff\xc2\x9b"))
	if got := output.text(); got != "start[31m?" {
		t.Errorf("got %q", got)
	}
	for range 100 {
		output.Write([]byte(strings.Repeat("\U0001F41D", 1000)))
	}
	output.Write([]byte("end"))
	got := output.text()
	if units := len(utf16.Encode([]rune(got))); units > 4000 || units < 3990 {
		t.Errorf("%d characters as JavaScript counts them", units)
	}
	if !strings.HasSuffix(got, "end") {
		t.Error("the end is missing")
	}
}

func TestReadProcess(t *testing.T) {
	self, ok := readProcess(os.Getpid())
	if !ok || self.parent != os.Getppid() {
		t.Errorf("got parent %d, want %d", self.parent, os.Getppid())
	}
	if self.memory < 1<<20 || self.memory > 1<<30 {
		t.Errorf("memory of %d bytes", self.memory)
	}
	if exact := anonymous(os.Getpid(), 0); exact < 1<<20 || exact > 1<<30 {
		t.Errorf("%d anonymous bytes", exact)
	}
	if got := anonymous(1<<30, 7); got != 7 {
		t.Errorf("a process that is gone has %d bytes", got)
	}
	if _, ok := readProcess(1 << 30); ok {
		t.Error("found a process that cannot exist")
	}
}

func TestDescends(t *testing.T) {
	all := map[int]process{1: {parent: 0}, 5: {parent: 1}, 6: {parent: 5}, 7: {parent: 6}, 8: {parent: 9}, 9: {parent: 8}}
	for pid, want := range map[int]bool{5: true, 7: true, 1: false, 8: false, 99: false} {
		if descends(all, pid, 5) != want {
			t.Errorf("%d: got %t", pid, !want)
		}
	}
}

func TestFilterFitsThePipe(t *testing.T) {
	program, err := filter()
	if err != nil {
		t.Fatal(err)
	}
	if len(program) == 0 || len(program)%8 != 0 || len(program) > 64<<10 {
		t.Errorf("%d bytes", len(program))
	}
}
