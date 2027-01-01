package convert

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/unicode"
	"golang.org/x/text/transform"
)

const (
	// The whole file is held in memory, at 10 to 30 times its size.
	dataBytesMax = 128 << 20
	depthMax     = 200
	// Counted while reading, so that YAML aliases cannot multiply a small file.
	valuesMax = 5_000_000
)

// object keeps its members in the order of the file. Values are nil, bool, string, number,
// []any or *object.
type object struct {
	members []member
	index   map[string]int
}

type member struct {
	key   string
	value any
}

// number is the text of a JSON number, so that no digit is lost.
type number string

// set replaces the value of a key that is already there.
func (o *object) set(key string, value any) {
	if o.index == nil {
		o.index = map[string]int{}
	}
	if position, exists := o.index[key]; exists {
		o.members[position].value = value
		return
	}
	o.index[key] = len(o.members)
	o.members = append(o.members, member{key, value})
}

func (o *object) get(key string) (any, bool) {
	position, exists := o.index[key]
	if !exists {
		return nil, false
	}
	return o.members[position].value, true
}

// budget bounds what a reader may build.
type budget struct{ values int }

func (b *budget) spend(depth int) error {
	b.values++
	if b.values > valuesMax {
		return fmt.Errorf("more than %d values", valuesMax)
	}
	if depth > depthMax {
		return fmt.Errorf("nested deeper than %d", depthMax)
	}
	return nil
}

var dataReaders = map[string]func([]byte) (any, error){
	"json": readJSON, "jsonl": readJSONLines, "yaml": readYAML, "toml": readTOML, "csv": readCSV, "tsv": readTSV, "xml": readXML,
}

var dataWriters = map[string]func(*bytes.Buffer, any) error{
	"json": writeJSON, "jsonl": writeJSONLines, "yaml": writeYAML, "toml": writeTOML, "csv": writeCSV, "tsv": writeTSV, "xml": writeXML,
}

func convertData(job Job) error {
	path := InputPath(job.From)
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if info.Size() > dataBytesMax {
		return fmt.Errorf("%w: data files may have %d bytes at most", errInvalid, dataBytesMax)
	}
	content, err := os.ReadFile(path)
	if err != nil {
		return err
	}

	// XML names its own encoding.
	if job.From != "xml" {
		if content, err = toUTF8(content); err != nil {
			return fmt.Errorf("%w: %w", errInvalid, err)
		}
	}
	value, err := dataReaders[job.From](content)
	if err != nil {
		return fmt.Errorf("%w: read %s: %w", errInvalid, job.From, err)
	}
	var output bytes.Buffer
	if err := dataWriters[job.To](&output, value); err != nil {
		return fmt.Errorf("%w: write %s: %w", errInvalid, job.To, err)
	}
	if int64(output.Len()) > job.OutputBytes {
		return errOutputTooLarge
	}
	return os.WriteFile(outputPath, output.Bytes(), 0o600)
}

// toUTF8 removes a byte order mark and reads anything that is not UTF-8 as Windows-1252,
// which is what Excel writes for CSV in western Europe.
func toUTF8(content []byte) ([]byte, error) {
	if bytes.HasPrefix(content, []byte("\xff\xfe")) || bytes.HasPrefix(content, []byte("\xfe\xff")) {
		decoder := unicode.UTF16(unicode.LittleEndian, unicode.ExpectBOM).NewDecoder()
		decoded, _, err := transform.Bytes(decoder, content)
		return decoded, err
	}
	content = bytes.TrimPrefix(content, []byte("\xef\xbb\xbf"))
	if utf8.Valid(content) {
		return content, nil
	}
	decoded, _, err := transform.Bytes(charmap.Windows1252.NewDecoder(), content)
	return decoded, err
}

var errMoreData = errors.New("there is more after the first value")
