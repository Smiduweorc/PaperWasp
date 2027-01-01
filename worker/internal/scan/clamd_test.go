package scan

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func readStream(connection io.Reader) []byte {
	command := make([]byte, len("zINSTREAM\x00"))
	io.ReadFull(connection, command)
	var content []byte
	for {
		var length uint32
		if binary.Read(connection, binary.BigEndian, &length) != nil || length == 0 {
			break
		}
		chunk := make([]byte, length)
		io.ReadFull(connection, chunk)
		content = append(content, chunk...)
	}
	return content
}

// clamd answers one connection with this text after reading the whole stream. It returns
// what it was sent.
func clamd(t *testing.T, answer string) (*Clamd, chan []byte) {
	socket := filepath.Join(t.TempDir(), "s")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	received := make(chan []byte, 1)
	go func() {
		connection, err := listener.Accept()
		if err != nil {
			return
		}
		defer connection.Close()
		content := readStream(connection)
		io.WriteString(connection, answer)
		received <- content
	}()
	return &Clamd{Socket: socket, MaxBytes: 1 << 20}, received
}

func TestVerdicts(t *testing.T) {
	cases := []struct {
		answer string
		want   error
	}{
		{"stream: OK\x00", nil},
		{"stream: Win.Test.EICAR_HDB-1 FOUND\x00", ErrInfected},
		{"stream: Heuristics.Limits.Exceeded.MaxFileSize FOUND\x00", ErrTooLarge},
		{"INSTREAM size limit exceeded. ERROR\x00", ErrTooLarge},
		{"stream: Can't allocate memory ERROR\x00", ErrFailed},
		{"stream: OK", ErrFailed},
		{"", ErrFailed},
	}
	for _, c := range cases {
		scanner, _ := clamd(t, c.answer)
		if err := scanner.File(t.Context(), strings.NewReader("x"), 1, 0); !errors.Is(err, c.want) {
			t.Errorf("%q: got %v, want %v", c.answer, err, c.want)
		}
	}
}

func TestWholeFileIsSent(t *testing.T) {
	for _, size := range []int{0, 1, chunkBytes - 1, chunkBytes, chunkBytes + 1} {
		scanner, received := clamd(t, "stream: OK\x00")
		content := bytes.Repeat([]byte("a"), size)
		if err := scanner.File(t.Context(), bytes.NewReader(content), int64(size), 0); err != nil {
			t.Errorf("%d bytes: %v", size, err)
		}
		if got := <-received; !bytes.Equal(got, content) {
			t.Errorf("%d bytes: clamd got %d", size, len(got))
		}
	}
}

func TestNoAnswerIsNeverClean(t *testing.T) {
	scanner, _ := clamd(t, "stream: OK\x00")
	ctx, cancel := context.WithTimeout(t.Context(), 300*time.Millisecond)
	defer cancel()
	if err := scanner.File(ctx, brokenDisk{}, 10, 0); !errors.Is(err, ErrFailed) {
		t.Errorf("half a file: %v", err)
	}
	gone := &Clamd{Socket: filepath.Join(t.TempDir(), "none"), MaxBytes: 10}
	if err := gone.File(t.Context(), strings.NewReader("x"), 1, 0); !errors.Is(err, ErrFailed) {
		t.Errorf("no socket: %v", err)
	}
	if err := gone.File(t.Context(), strings.NewReader("x"), 11, 0); !errors.Is(err, ErrTooLarge) {
		t.Errorf("over the limit: %v", err)
	}
	clean, _ := clamd(t, "stream: OK\x00")
	if err := clean.Check(t.Context()); err == nil {
		t.Error("a scanner that misses EICAR was accepted")
	}
}

type brokenDisk struct{}

func (brokenDisk) ReadAt([]byte, int64) (int, error) { return 0, errors.New("disk") }

func TestEveryByteIsSentInPieces(t *testing.T) {
	const size, border = 1000, 100
	content := bytes.Repeat([]byte("a"), size)
	copy(content[border-3:], "VIRUS")
	socket := filepath.Join(t.TempDir(), "s")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	var pieces [][]byte
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			piece := readStream(connection)
			pieces = append(pieces, piece)
			answer := "stream: OK\x00"
			if bytes.Contains(piece, []byte("VIRUS")) {
				answer = "stream: Test FOUND\x00"
			}
			io.WriteString(connection, answer)
			connection.Close()
		}
	}()
	scanner := &Clamd{Socket: socket, MaxBytes: border}
	if err := scanner.File(t.Context(), bytes.NewReader(content), size, border); !errors.Is(err, ErrInfected) {
		t.Errorf("on a border: got %v", err)
	}

	pieces = nil
	clean := make([]byte, size)
	for i := range clean {
		clean[i] = byte(i * 7 / 5)
	}
	if err := scanner.File(t.Context(), bytes.NewReader(clean), size, border); err != nil {
		t.Fatal(err)
	}
	joined := pieces[0]
	for _, piece := range pieces[1:] {
		joined = append(joined, piece[border/2:]...)
	}
	if !bytes.Equal(joined, clean) {
		t.Errorf("%d pieces do not add up to the file", len(pieces))
	}
}
