// Package convert runs inside the sandbox: it checks that the input is what it claims to be,
// then starts the one program that converts it. All of it handles hostile bytes, so the
// supervisor trusts nothing it writes except the exit code's meaning.
package convert

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"

	"golang.org/x/sys/unix"

	"paperwasp/worker/internal/gateway"
)

// Paths as the sandbox sees them.
const (
	WorkDir  = "/work"
	inputDir = "/input"
	TempDir  = WorkDir + "/tmp"

	// OutputName is the result, inside the work folder.
	OutputName = "output"
	outputPath = WorkDir + "/" + OutputName
)

// Exit codes that tell the supervisor what went wrong.
const (
	ExitFailed         = 20
	ExitInvalid        = 21
	ExitEncrypted      = 22
	ExitOutputTooLarge = 23
	ExitOutOfMemory    = 24
)

var (
	errInvalid        = errors.New("invalid input")
	errEncrypted      = errors.New("encrypted input")
	errOutputTooLarge = errors.New("output too large")
	errOutOfMemory    = errors.New("out of memory")
)

// Job is one conversion. The supervisor sends it over standard input.
type Job struct {
	From        string          `json:"from"`
	To          string          `json:"to"`
	Options     gateway.Options `json:"options"`
	MemoryBytes int64           `json:"memoryBytes"`
	OutputBytes int64           `json:"outputBytes"`
	CPUSeconds  int             `json:"cpuSeconds"`
	Threads     int             `json:"threads"`
}

// InputPath is where the sandbox finds the input. LibreOffice and Calibre go by the ending.
func InputPath(format string) string {
	return inputDir + "/input." + format
}

type group struct {
	from, to []string
	run      func(Job) error
}

var (
	pictures      = []string{"png", "jpeg", "webp", "avif", "tiff", "gif"}
	video         = []string{"mp4", "mov", "mkv", "webm", "avi", "ts", "flv", "wmv", "mpg", "3gp", "ogv"}
	videoTargets  = []string{"mp4", "mkv", "webm", "mov", "avi", "ts"}
	audioTargets  = []string{"mp3", "wav", "flac", "ogg", "opus", "m4a", "aac", "aiff", "ac3", "wma"}
	audio         = slices.Concat(audioTargets, []string{"amr", "caf", "m4b", "mka"})
	subtitles     = []string{"srt", "vtt", "ass"}
	data          = []string{"json", "jsonl", "yaml", "toml", "csv", "tsv", "xml"}
	textDocuments = []string{"docx", "doc", "odt", "rtf"}
)

// The same pairs as in backend/src/conversions/catalogue.ts.
var groups = []group{
	{slices.Concat(pictures, []string{"heic", "svg", "bmp"}), pictures, picture},
	{textDocuments, []string{"pdf", "docx", "odt", "html"}, office},
	{textDocuments, []string{"txt"}, officeText},
	{[]string{"xlsx", "xls", "ods"}, []string{"pdf", "xlsx", "ods", "csv"}, office},
	{[]string{"pptx", "ppt", "odp"}, []string{"pdf", "pptx", "odp"}, office},
	{[]string{"md", "html", "rst", "org", "tex"}, []string{"docx", "odt", "html", "md", "txt"}, markup},
	{[]string{"pdf"}, []string{"txt"}, pdfText},
	{[]string{"pdf"}, []string{"png", "jpeg"}, pdfPages},
	{video, videoTargets, transcodeVideo},
	{video, []string{"gif"}, animate},
	{slices.Concat(video, audio), audioTargets, transcodeAudio},
	{subtitles, subtitles, transcodeSubtitles},
	{[]string{"epub", "mobi", "azw3", "fb2"}, []string{"epub", "mobi", "azw3", "pdf", "txt"}, ebook},
	{data, data, convertData},
}

func find(from, to string) (func(Job) error, bool) {
	if from == to && !slices.Contains(pictures, from) {
		return nil, false
	}
	index := slices.IndexFunc(groups, func(g group) bool {
		return slices.Contains(g.from, from) && slices.Contains(g.to, to)
	})
	if index < 0 {
		return nil, false
	}
	return groups[index].run, true
}

// Supported reports whether this program knows the pair. The input format becomes part of a
// path, so the supervisor asks before it builds one.
func Supported(from, to string) bool {
	_, found := find(from, to)
	return found
}

// Main converts and returns the exit code. It writes what went wrong to standard error.
func Main(stdin io.Reader) int {
	var job Job
	if err := json.NewDecoder(stdin).Decode(&job); err != nil {
		fmt.Fprintln(os.Stderr, "read job:", err)
		return ExitFailed
	}
	if err := convert(job); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		return exitCode(err)
	}
	return 0
}

func convert(job Job) error {
	run, found := find(job.From, job.To)
	if !found {
		return fmt.Errorf("no converter from %s to %s", job.From, job.To)
	}
	if err := limit(job); err != nil {
		return err
	}
	if err := os.Mkdir(TempDir, 0o700); err != nil {
		return err
	}
	if err := checkType(InputPath(job.From), job.From); err != nil {
		return err
	}
	if err := run(job); err != nil {
		return err
	}
	return fillEmpty(job.To)
}

// fillEmpty makes the text of a blank document one empty line, because the gateway takes no
// result of 0 bytes. For any other format such a result is a fault.
func fillEmpty(to string) error {
	info, err := os.Stat(outputPath)
	if err != nil || info.Size() > 0 {
		return err
	}
	if to != "txt" && to != "md" && to != "html" {
		return errors.New("the converter wrote an empty file")
	}
	return os.WriteFile(outputPath, []byte("\n"), 0o600)
}

func exitCode(err error) int {
	switch {
	case errors.Is(err, errInvalid):
		return ExitInvalid
	case errors.Is(err, errEncrypted):
		return ExitEncrypted
	case errors.Is(err, errOutputTooLarge), errors.Is(err, unix.EFBIG):
		return ExitOutputTooLarge
	case errors.Is(err, errOutOfMemory):
		return ExitOutOfMemory
	default:
		return ExitFailed
	}
}

// limit binds this process and everything it starts. They count per process, except the
// number of processes; the supervisor watches the sum.
func limit(job Job) error {
	const megabyte = 1 << 20
	limits := []struct {
		resource int
		value    uint64
	}{
		{unix.RLIMIT_CPU, uint64(job.CPUSeconds)},
		// Not RLIMIT_AS: GHC and Chromium reserve terabytes of addresses they never use.
		{unix.RLIMIT_DATA, uint64(job.MemoryBytes)},
		{unix.RLIMIT_FSIZE, uint64(job.OutputBytes)},
		{unix.RLIMIT_NPROC, 1024},
		{unix.RLIMIT_NOFILE, 4096},
		{unix.RLIMIT_STACK, 8 * megabyte},
		{unix.RLIMIT_CORE, 0},
	}
	for _, l := range limits {
		if err := unix.Setrlimit(l.resource, &unix.Rlimit{Cur: l.value, Max: l.value}); err != nil {
			return fmt.Errorf("set limit %d: %w", l.resource, err)
		}
	}
	return nil
}
