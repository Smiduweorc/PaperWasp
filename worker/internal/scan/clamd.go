// Package scan asks ClamAV about a file.
package scan

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"time"
)

const (
	chunkBytes     = 256 << 10
	answerBytesMax = 4096
	overlapBytes   = 16 << 20
	// WholeBytesMax is the most that clamd takes at once, with this image's settings.
	WholeBytesMax = 2000 << 20
	dialTimeout   = 5 * time.Second
	scanBase      = 5 * time.Minute
	scanBytesMin  = 5 << 20 // per second
)

var (
	// ErrInfected means that the scanner found something. The error text names it.
	ErrInfected = errors.New("infected")
	// ErrTooLarge means that the file is over a limit of the scanner, so it was not fully read.
	ErrTooLarge = errors.New("over the scanner's limit")
	// ErrFailed means that there is no answer to rely on.
	ErrFailed = errors.New("scan failed")
)

// Clamd sends files to clamd over its unix socket. Safe for concurrent use.
type Clamd struct {
	Socket   string
	MaxBytes int64
}

// File returns nil only when clamd read all of it and found nothing. With pieceBytes above
// 0 the size has no limit; neighbours overlap, so that a signature on a border is still seen whole.
func (c *Clamd) File(ctx context.Context, file io.ReaderAt, size, pieceBytes int64) error {
	piece, overlap := c.MaxBytes, int64(0)
	if pieceBytes > 0 {
		piece = min(c.MaxBytes, pieceBytes)
		overlap = min(piece/2, overlapBytes)
	} else if size > c.MaxBytes {
		return ErrTooLarge
	}
	for start := int64(0); ; start += piece - overlap {
		length := min(piece, size-start)
		if err := c.piece(ctx, io.NewSectionReader(file, start, length), length); err != nil {
			return err
		}
		if start+length >= size {
			return nil
		}
	}
}

func (c *Clamd) piece(ctx context.Context, content io.Reader, size int64) error {
	ctx, cancel := context.WithTimeout(ctx, scanBase+time.Duration(size/scanBytesMin)*time.Second)
	defer cancel()

	answer, err := c.stream(ctx, content)
	if ctx.Err() != nil {
		return fmt.Errorf("%w: %w", ErrFailed, context.Cause(ctx))
	}
	finding := verdict(answer)
	if finding == nil && err != nil {
		return fmt.Errorf("%w: clean, but not all of it was sent: %w", ErrFailed, err)
	}
	if answer == "" {
		return fmt.Errorf("%w: %w", ErrFailed, err)
	}
	return finding
}

// Version names the scanner and its signatures, such as "ClamAV 1.4.6/27800/Thu Dec 31".
func (c *Clamd) Version(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, dialTimeout)
	defer cancel()
	connection, err := new(net.Dialer).DialContext(ctx, "unix", c.Socket)
	if err != nil {
		return "", err
	}
	defer connection.Close()
	stop := context.AfterFunc(ctx, func() { connection.Close() })
	defer stop()
	if _, err := io.WriteString(connection, "zVERSION\x00"); err != nil {
		return "", err
	}
	answer, err := bufio.NewReader(io.LimitReader(connection, answerBytesMax)).ReadString(0)
	return strings.TrimSuffix(answer, "\x00"), err
}

func verdict(answer string) error {
	if answer == "stream: OK" {
		return nil
	}
	if strings.HasPrefix(answer, "INSTREAM size limit exceeded") {
		return ErrTooLarge
	}
	if name, found := strings.CutSuffix(strings.TrimPrefix(answer, "stream: "), " FOUND"); found {
		// With AlertExceedsMax, clamd reports a file it gave up on as this finding.
		if strings.HasPrefix(name, "Heuristics.Limits.Exceeded") {
			return ErrTooLarge
		}
		return fmt.Errorf("%w: %s", ErrInfected, name)
	}
	return fmt.Errorf("%w: unexpected answer", ErrFailed)
}

// stream returns clamd's answer. The answer counts even if sending failed, because clamd
// closes the connection as soon as it has an opinion.
func (c *Clamd) stream(ctx context.Context, file io.Reader) (string, error) {
	dialer := net.Dialer{Timeout: dialTimeout}
	connection, err := dialer.DialContext(ctx, "unix", c.Socket)
	if err != nil {
		return "", err
	}
	defer connection.Close()
	stop := context.AfterFunc(ctx, func() { connection.Close() })
	defer stop()

	sendErr := send(connection, file)
	answer, readErr := bufio.NewReader(io.LimitReader(connection, answerBytesMax)).ReadString(0)
	if readErr != nil {
		return "", errors.Join(sendErr, readErr)
	}
	return strings.TrimSuffix(answer, "\x00"), sendErr
}

func send(connection io.Writer, file io.Reader) error {
	if _, err := io.WriteString(connection, "zINSTREAM\x00"); err != nil {
		return err
	}
	buffer := make([]byte, 4+chunkBytes)
	for {
		count, err := io.ReadFull(file, buffer[4:])
		if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
			return err
		}
		// A chunk of length zero ends the stream, which is also what an empty read sends.
		binary.BigEndian.PutUint32(buffer, uint32(count))
		if _, err := connection.Write(buffer[:4+count]); err != nil {
			return err
		}
		if count == 0 {
			return nil
		}
	}
}

// The EICAR test file. Joined at run time, so that scanners leave this source and binary alone.
var eicarHalves = []string{`X5O!P%@AP[4\PZX54(P^)7CC)7}$`, `EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`}

// Check proves that clamd answers and has signatures loaded.
func (c *Clamd) Check(ctx context.Context) error {
	eicar := strings.Join(eicarHalves, "")
	if err := c.File(ctx, strings.NewReader(eicar), int64(len(eicar)), 0); !errors.Is(err, ErrInfected) {
		return fmt.Errorf("the scanner did not recognise the EICAR test file: %w", errors.Join(ErrFailed, err))
	}
	return nil
}
