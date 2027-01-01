package convert

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

// Probe runs inside the sandbox at start and returns an error for every wall that is missing.
func Probe() error {
	var problems []error
	problem := func(text string, arguments ...any) {
		problems = append(problems, fmt.Errorf(text, arguments...))
	}

	for _, path := range []string{"/", "/usr", "/dev"} {
		if err := os.WriteFile(filepath.Join(path, "paperwasp-probe"), nil, 0o600); err == nil {
			problem("%s is writable", path)
		}
	}
	for _, path := range []string{"/home", "/root", "/run", "/var/run", "/scratch", "/etc/hostname", "/sys"} {
		if _, err := os.Lstat(path); err == nil {
			problem("%s is visible", path)
		}
	}
	for _, name := range []string{"AMQP_URL", "GATEWAY_URL"} {
		if _, set := os.LookupEnv(name); set {
			problem("the environment holds %s", name)
		}
	}
	if connection, err := net.Dial("udp", "192.0.2.1:53"); err == nil {
		connection.Close()
		problem("a network socket can be opened")
	}
	if err := unix.Unshare(unix.CLONE_NEWUSER); err == nil {
		problem("a user namespace can be made")
	}
	if err := unix.PtraceSeize(os.Getppid()); err == nil {
		problem("ptrace works")
	}
	if os.Getppid() > 2 {
		problem("processes outside are visible")
	}
	return errors.Join(problems...)
}
