// Package storage moves file bytes over signed URLs.
package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"time"

	"paperwasp/worker/internal/gateway"
)

const (
	tries = 3
	// A transfer slower than this on average is given up.
	bytesPerSecondMin = 1 << 20
	transferBase      = time.Minute
)

// ErrTransfer means that the bytes could not be moved in three tries.
var ErrTransfer = errors.New("transfer failed")

// Client is safe for concurrent use.
type Client struct {
	HTTP *http.Client
	// RetryPause is the wait after the first failure; it doubles after the second.
	RetryPause time.Duration
}

// Download writes exactly size bytes to a new file at path.
func (c *Client) Download(ctx context.Context, address, path string, size int64) error {
	return c.retry(ctx, size, func(ctx context.Context) error {
		return c.downloadOnce(ctx, address, path, size)
	})
}

func (c *Client) downloadOnce(ctx context.Context, address, path string, size int64) (err error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return errors.New("bad address")
	}
	response, err := c.HTTP.Do(request)
	if err != nil {
		return gateway.WithoutURL(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("status %d", response.StatusCode)
	}

	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, file.Close()) }()

	// One byte more than promised is enough to notice a longer file.
	written, err := io.Copy(file, io.LimitReader(response.Body, size+1))
	if err != nil {
		return gateway.WithoutURL(err)
	}
	if written != size {
		return fmt.Errorf("expected %d bytes, got %d or more", size, written)
	}
	return nil
}

// Upload sends the file in the pieces the gateway asked for, and calls onPart after each.
func (c *Client) Upload(ctx context.Context, file io.ReaderAt, size int64, upload gateway.Upload, onPart func(bytes int64)) ([]gateway.Part, error) {
	if upload.PartBytes < 1 {
		return nil, fmt.Errorf("%w: part size %d", ErrTransfer, upload.PartBytes)
	}
	// An empty result is still one part.
	partsNeeded := max(1, (size+upload.PartBytes-1)/upload.PartBytes)
	if int64(len(upload.Parts)) != partsNeeded {
		return nil, fmt.Errorf("%w: %d parts offered, %d needed", ErrTransfer, len(upload.Parts), partsNeeded)
	}

	parts := make([]gateway.Part, 0, len(upload.Parts))
	for index, target := range upload.Parts {
		offset := int64(index) * upload.PartBytes
		length := min(upload.PartBytes, size-offset)
		if target.Number != index+1 {
			return nil, fmt.Errorf("%w: part %d has number %d", ErrTransfer, index+1, target.Number)
		}

		var etag string
		err := c.retry(ctx, length, func(ctx context.Context) (err error) {
			etag, err = c.uploadOnce(ctx, target.URL, io.NewSectionReader(file, offset, length), length)
			return err
		})
		if err != nil {
			return nil, fmt.Errorf("part %d: %w", target.Number, err)
		}
		parts = append(parts, gateway.Part{Number: target.Number, ETag: etag})
		onPart(length)
	}
	return parts, nil
}

func (c *Client) uploadOnce(ctx context.Context, address string, body io.Reader, length int64) (string, error) {
	if length == 0 {
		body = http.NoBody
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, address, body)
	if err != nil {
		return "", errors.New("bad address")
	}
	request.ContentLength = length

	response, err := c.HTTP.Do(request)
	if err != nil {
		return "", gateway.WithoutURL(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("status %d", response.StatusCode)
	}
	etag := response.Header.Get("ETag")
	if etag == "" {
		return "", errors.New("the answer has no ETag")
	}
	return etag, nil
}

func (c *Client) retry(ctx context.Context, bytes int64, transfer func(context.Context) error) error {
	timeout := transferBase + time.Duration(bytes/bytesPerSecondMin)*time.Second
	pause := c.RetryPause

	for try := 1; ; try++ {
		tryContext, cancel := context.WithTimeout(ctx, timeout)
		err := transfer(tryContext)
		cancel()
		if err == nil {
			return nil
		}
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		if try == tries {
			return fmt.Errorf("%w: %w", ErrTransfer, err)
		}

		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case <-time.After(pause/2 + rand.N(pause)):
		}
		pause *= 2
	}
}
