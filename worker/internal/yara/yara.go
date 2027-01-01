// Package yara searches a whole file for YARA rules, of any size. ClamAV cannot do that: it
// takes 2 GiB at most, and reads larger files in pieces.
package yara

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"paperwasp/worker/internal/sandbox"
	"paperwasp/worker/internal/scan"
)

const (
	program      = "/usr/local/bin/yr"
	builtInRules = "/usr/local/share/paperwasp/yara/paperwasp.yar"
	// control is in builtInRules and matches every file.
	control = "paperwasp_control"

	compileTimeout = 2 * time.Minute
	searchBase     = 60
	searchBytesMin = 20 << 20 // per second
	memoryBytes    = 2 << 30
)

// Rules are ready to use. Build them with [Compile].
type Rules struct {
	compiled string
	// Own is true when the operator added rules, which then apply to files of every size.
	Own bool
}

// Compile reads the built-in rules and those in ownFolder, if it is not empty. The result
// goes into folder. A mistake in a rule is an error, so that it is not simply missing later.
func Compile(ctx context.Context, folder, ownFolder string) (*Rules, error) {
	rules := &Rules{compiled: filepath.Join(folder, "rules.yarc"), Own: ownFolder != ""}
	arguments := []string{"compile", "--output", rules.compiled, builtInRules}
	if rules.Own {
		arguments = append(arguments, "own:"+ownFolder)
	}
	ctx, cancel := context.WithTimeout(ctx, compileTimeout)
	defer cancel()
	command := exec.CommandContext(ctx, program, arguments...)
	command.Env = []string{"HOME=" + folder}
	if output, err := command.CombinedOutput(); err != nil {
		return nil, fmt.Errorf("compile YARA rules: %w: %s", err, strings.TrimSpace(string(output)))
	}
	if _, err := os.Stat(rules.compiled); err != nil {
		return nil, fmt.Errorf("compile YARA rules: %w", err)
	}
	return rules, nil
}

// File returns nil only when the whole file was searched and nothing matched. work is an
// empty folder that the search may write to.
func (r *Rules) File(ctx context.Context, path, work string, size int64) error {
	ran, err := sandbox.Program(ctx, sandbox.Search{
		Input:       path,
		Rules:       r.compiled,
		Work:        work,
		Seconds:     searchBase + int(size/searchBytesMin),
		MemoryBytes: memoryBytes,
	}, program, "scan", "--compiled-rules", "--output-format", "ndjson", "--disable-console-logs", sandbox.RulesPath, sandbox.SearchPath)
	if err != nil {
		return fmt.Errorf("%w: %w", scan.ErrFailed, err)
	}
	if ran.Reason != sandbox.NotStopped || ran.ExitCode != 0 {
		return fmt.Errorf("%w: YARA ended with code %d %s", scan.ErrFailed, ran.ExitCode, ran.Reason)
	}
	return verdict(ran.Detail)
}

func verdict(output string) error {
	var names []string
	for line := range strings.Lines(output) {
		var answer struct {
			Rules []struct {
				Identifier string `json:"identifier"`
			} `json:"rules"`
		}
		if json.Unmarshal([]byte(line), &answer) != nil {
			continue
		}
		for _, rule := range answer.Rules {
			names = append(names, rule.Identifier)
		}
	}
	if !slices.Contains(names, control) {
		return errors.Join(scan.ErrFailed, errors.New("YARA did not read the file"))
	}
	names = slices.DeleteFunc(names, func(name string) bool { return name == control })
	if len(names) > 0 {
		return fmt.Errorf("%w: YARA %s", scan.ErrInfected, strings.Join(names, ", "))
	}
	return nil
}
