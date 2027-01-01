package sandbox

import (
	"bytes"
	"encoding/binary"
	"fmt"

	"github.com/elastic/go-seccomp-bpf"
	"github.com/elastic/go-seccomp-bpf/arch"
	"golang.org/x/net/bpf"
	"golang.org/x/sys/unix"
)

// Nothing a converter needs, and each one has been a way out of a sandbox before. The
// container's own profile is an allow list and applies as well.
var deniedCalls = []string{
	"unshare", "setns", "mount", "umount2", "pivot_root", "chroot",
	"open_tree", "move_mount", "fsopen", "fsconfig", "fsmount", "fspick", "mount_setattr",
	"ptrace", "process_vm_readv", "process_vm_writev", "kcmp", "pidfd_getfd",
	"bpf", "perf_event_open", "userfaultfd",
	"io_uring_setup", "io_uring_enter", "io_uring_register",
	"add_key", "request_key", "keyctl",
	"name_to_handle_at", "open_by_handle_at",
	"init_module", "finit_module", "delete_module", "kexec_load",
	"syslog", "quotactl", "acct", "swapon", "swapoff", "reboot",
	"personality",
	// Memory that no limit in this package would see.
	"shmget", "shmat", "shmctl",
}

// filter returns the seccomp program for bwrap's --seccomp.
func filter() ([]byte, error) {
	errno := func(number unix.Errno) seccomp.Action {
		return seccomp.ActionErrno | seccomp.Action(number)
	}
	// "BitsSet" matches when any of the bits is set.
	newNamespace := seccomp.ArgumentConditions{{Argument: 0, Operation: seccomp.BitsSet, Value: unix.CLONE_NEWUSER |
		unix.CLONE_NEWNS | unix.CLONE_NEWPID | unix.CLONE_NEWNET | unix.CLONE_NEWIPC | unix.CLONE_NEWUTS | unix.CLONE_NEWCGROUP}}
	notUnix := seccomp.ArgumentConditions{{Argument: 0, Operation: seccomp.NotEqual, Value: unix.AF_UNIX}}
	policy := seccomp.Policy{
		DefaultAction: seccomp.ActionAllow,
		Syscalls: []seccomp.SyscallGroup{
			{Action: errno(unix.EPERM), Names: deniedCalls},
			// ENOSYS makes glibc fall back to clone, whose flags a filter can read, and makes
			// programs fall back from memfd to files, which are counted.
			{Action: errno(unix.ENOSYS), Names: []string{"clone3", "memfd_create", "memfd_secret"}},
			{Action: errno(unix.EPERM), NamesWithCondtions: []seccomp.NameWithConditions{
				{Name: "clone", Conditions: newNamespace},
			}},
			{Action: errno(unix.EAFNOSUPPORT), NamesWithCondtions: []seccomp.NameWithConditions{
				{Name: "socket", Conditions: notUnix},
			}},
		},
	}
	program, err := policy.Assemble()
	if err != nil {
		return nil, fmt.Errorf("seccomp policy: %w", err)
	}

	// The library lets calls of another architecture through to the default action, which is
	// "allow" here, so 32-bit calls would pass unseen.
	native, err := arch.GetInfo("")
	if err != nil {
		return nil, fmt.Errorf("seccomp architecture: %w", err)
	}
	const archOffset = 4
	program = append([]bpf.Instruction{
		bpf.LoadAbsolute{Off: archOffset, Size: 4},
		bpf.JumpIf{Cond: bpf.JumpEqual, Val: uint32(native.ID), SkipTrue: 1},
		bpf.RetConstant{Val: uint32(seccomp.ActionKillProcess)},
	}, program...)

	raw, err := bpf.Assemble(program)
	if err != nil {
		return nil, fmt.Errorf("seccomp assemble: %w", err)
	}
	var encoded bytes.Buffer
	for _, instruction := range raw {
		if err := binary.Write(&encoded, binary.NativeEndian, unix.SockFilter{
			Code: instruction.Op, Jt: instruction.Jt, Jf: instruction.Jf, K: instruction.K,
		}); err != nil {
			return nil, fmt.Errorf("seccomp encode: %w", err)
		}
	}
	return encoded.Bytes(), nil
}
