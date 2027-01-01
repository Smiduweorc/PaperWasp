//go:build e2e

package scan

import (
	"archive/zip"
	"bytes"
	"crypto/rand"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

// nested is a ZIP in a ZIP, and so on.
func nested(t *testing.T, depth int, content []byte) []byte {
	for range depth {
		var buffer bytes.Buffer
		archive := zip.NewWriter(&buffer)
		entry, err := archive.Create("inner.zip")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write(content); err != nil {
			t.Fatal(err)
		}
		if err := archive.Close(); err != nil {
			t.Fatal(err)
		}
		content = buffer.Bytes()
	}
	return content
}

// Needs a clamd with this folder's configuration behind CLAMD_SOCKET.
func TestRealClamd(t *testing.T) {
	socket := os.Getenv("CLAMD_SOCKET")
	if socket == "" {
		t.Skip("CLAMD_SOCKET is not set")
	}
	clamd := &Clamd{Socket: socket, MaxBytes: 2000 << 20}
	if err := clamd.Check(t.Context()); err != nil {
		t.Fatal(err)
	}
	eicar := []byte(strings.Join(eicarHalves, ""))
	noise := make([]byte, 100<<20)
	rand.Read(noise)
	cases := []struct {
		name  string
		input []byte
		want  error
	}{
		{"text", []byte("hello"), nil},
		{"empty", nil, nil},
		{"100 MB of noise", noise, nil},
		{"EICAR in a ZIP", nested(t, 1, eicar), ErrInfected},
		{"EICAR five ZIPs deep", nested(t, 5, eicar), ErrInfected},
		{"deeper than the scanner looks", nested(t, 40, eicar), ErrTooLarge},
	}
	for _, c := range cases {
		start := time.Now()
		if err := clamd.File(t.Context(), bytes.NewReader(c.input), int64(len(c.input)), 0); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
		t.Logf("%s: %d ms", c.name, time.Since(start).Milliseconds())
	}
}
