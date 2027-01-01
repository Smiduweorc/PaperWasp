package sandbox

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
)

// ErrOneWall means that only bubblewrap separates a converter from this machine.
var ErrOneWall = errors.New("no gVisor found around this worker: run it with runsc, set SECOND_WALL=vm if it has a virtual machine to itself, or ALLOW_SINGLE_ISOLATION=true for a trial")

// Check proves both walls. It returns which second wall there is: "gvisor", "vm" or "none".
func Check(ctx context.Context, virtualMachine, allowSingle bool) (wall string, err error) {
	wall = "none"
	version, err := os.ReadFile("/proc/version")
	if err != nil {
		return "", fmt.Errorf("read kernel version: %w", err)
	}
	if IsGVisor(string(version)) {
		wall = "gvisor"
	} else if virtualMachine {
		wall = "vm"
	}
	if wall == "none" && !allowSingle {
		return "", ErrOneWall
	}

	if err := probe(ctx); err != nil {
		return "", fmt.Errorf("the sandbox does not hold: %w", err)
	}
	return wall, nil
}

// IsGVisor reports whether the text of /proc/version comes from gVisor's kernel.
func IsGVisor(version string) bool {
	fields := strings.Fields(version)
	return len(fields) > 2 && strings.HasSuffix(fields[2], "-gvisor")
}
