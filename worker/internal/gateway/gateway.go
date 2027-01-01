// Package gateway talks to the Worker gateway.
package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"time"
)

const (
	callTimeout      = 10 * time.Second
	answerBytesMax   = 4 << 20
	retryPauseFirst  = time.Second
	retryPauseMax    = 30 * time.Second
	defaultRetryTime = 15 * time.Minute
)

var (
	// ErrLost means that the task belongs to another worker, or to none.
	ErrLost = errors.New("the task is no longer this worker's")
	// ErrRefused means that the gateway will never accept this call.
	ErrRefused = errors.New("the gateway refused the call")
	// ErrTooLarge means that the result is over the limit.
	ErrTooLarge = errors.New("the gateway refused the size")
	// ErrUnavailable means that the gateway did not answer in time, retries included.
	ErrUnavailable = errors.New("the gateway is unavailable")
)

// Client is safe for concurrent use.
type Client struct {
	Base *url.URL
	HTTP *http.Client
	// RetryFor is how long a call is repeated. Zero means 15 minutes.
	RetryFor time.Duration
}

// Message is what the queue holds.
type Message struct {
	TaskID  string `json:"taskId"`
	Attempt int    `json:"attempt"`
	Token   string `json:"token"`
}

// Task is the answer to a claim.
type Task struct {
	Lease            string  `json:"lease"`
	HeartbeatSeconds int     `json:"heartbeatSeconds"`
	Input            Input   `json:"input"`
	Scan             Scan    `json:"scan"`
	Target           string  `json:"target"`
	ResultFormat     string  `json:"resultFormat"`
	Options          Options `json:"options"`
	Limits           Limits  `json:"limits"`
}

// Input says where the file is and what it claims to be.
type Input struct {
	URL    string `json:"url"`
	Size   int64  `json:"size"`
	Format string `json:"format"`
}

// Scan is what an administrator set.
type Scan struct {
	Enabled bool `json:"enabled"`
	// PieceBytes is nil for formats that a scanner has to unpack as a whole.
	PieceBytes *int64 `json:"pieceBytes"`
	// Patterns is "large", "all" or "off".
	Patterns string `json:"patterns"`
	// AcceptUnscannable lets files through that are too large to unpack.
	AcceptUnscannable bool `json:"acceptUnscannable"`
}

// Options are the user's choices. Nil or empty means the converter's default.
type Options struct {
	Quality       *int   `json:"quality,omitempty"`
	MaxWidth      *int   `json:"maxWidth,omitempty"`
	MaxHeight     *int   `json:"maxHeight,omitempty"`
	StripMetadata *bool  `json:"stripMetadata,omitempty"`
	DPI           *int   `json:"dpi,omitempty"`
	VideoQuality  string `json:"videoQuality,omitempty"`
	AudioBitrate  *int   `json:"audioBitrate,omitempty"`
}

// Limits bound one conversion.
type Limits struct {
	Seconds     int   `json:"seconds"`
	MemoryBytes int64 `json:"memoryBytes"`
	OutputBytes int64 `json:"outputBytes"`
}

// Part is one uploaded piece of the result.
type Part struct {
	Number int    `json:"number"`
	ETag   string `json:"etag"`
}

// Upload says how to split the result and where each piece goes.
type Upload struct {
	PartBytes int64 `json:"partBytes"`
	Parts     []struct {
		Number int    `json:"number"`
		URL    string `json:"url"`
	} `json:"parts"`
}

// Report is the body of finish.
type Report struct {
	Lease     string  `json:"lease"`
	Outcome   string  `json:"outcome"`
	Parts     []Part  `json:"parts"`
	ErrorCode *string `json:"errorCode"`
	Detail    *string `json:"detail"`
	CPUMillis int64   `json:"cpuMillis"`
	// Scan says what looked at the whole input and found nothing. Nil means that nothing did.
	Scan *string `json:"scan"`
}

// Claim takes the task. Repeating it is safe: a second claim voids the first lease.
func (c *Client) Claim(ctx context.Context, message Message, workerID string) (Task, error) {
	var task Task
	body := map[string]any{"workerId": workerID, "attempt": message.Attempt}
	if err := c.callRetry(ctx, message, "claim", body, &task); err != nil {
		return Task{}, err
	}
	return task, task.check()
}

func (t Task) check() error {
	source, err := url.Parse(t.Input.URL)
	if err != nil || source.Host == "" {
		return fmt.Errorf("claim answer: input address: %w", ErrRefused)
	}
	if t.Lease == "" || t.HeartbeatSeconds < 1 || t.Input.Size < 0 {
		return fmt.Errorf("claim answer: lease, heartbeat or size: %w", ErrRefused)
	}
	if t.Limits.Seconds < 1 || t.Limits.MemoryBytes < 1 || t.Limits.OutputBytes < 1 {
		return fmt.Errorf("claim answer: limits: %w", ErrRefused)
	}
	return nil
}

// Heartbeat makes one try, because the next one is seconds away.
func (c *Client) Heartbeat(ctx context.Context, message Message, lease string, progress int) (cancel bool, err error) {
	var answer struct {
		Cancel bool `json:"cancel"`
	}
	err = c.call(ctx, message, "heartbeat", map[string]any{"lease": lease, "progress": progress}, &answer)
	return answer.Cancel, err
}

// Output asks for the signed URLs of a result of this size.
func (c *Client) Output(ctx context.Context, message Message, lease string, size int64) (Upload, error) {
	var upload Upload
	err := c.callRetry(ctx, message, "output", map[string]any{"lease": lease, "size": size}, &upload)
	return upload, err
}

// Finish reports the result. If an earlier try arrived and its answer was lost, the gateway
// answers 409, which is [ErrLost] and as good as done.
func (c *Client) Finish(ctx context.Context, message Message, report Report) error {
	return c.callRetry(ctx, message, "finish", report, &struct{}{})
}

func (c *Client) callRetry(ctx context.Context, message Message, name string, body, answer any) error {
	retryFor := c.RetryFor
	if retryFor == 0 {
		retryFor = defaultRetryTime
	}
	deadline := time.Now().Add(retryFor)
	pause := retryPauseFirst

	for {
		err := c.call(ctx, message, name, body, answer)
		if !errors.Is(err, ErrUnavailable) {
			return err
		}
		if time.Now().Add(pause).After(deadline) {
			return err
		}

		jittered := pause/2 + rand.N(pause)
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case <-time.After(jittered):
		}
		pause = min(pause*2, retryPauseMax)
	}
}

func (c *Client) call(ctx context.Context, message Message, name string, body, answer any) error {
	encoded, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("%s: encode: %w", name, err)
	}
	callContext, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()

	address := c.Base.JoinPath("tasks", message.TaskID, name).String()
	request, err := http.NewRequestWithContext(callContext, http.MethodPost, address, bytes.NewReader(encoded))
	if err != nil {
		return fmt.Errorf("%s: %w", name, ErrRefused)
	}
	request.Header.Set("Authorization", "Bearer "+message.Token)
	request.Header.Set("Content-Type", "application/json")

	response, err := c.HTTP.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		return fmt.Errorf("%s: %w: %w", name, ErrUnavailable, WithoutURL(err))
	}
	defer response.Body.Close()

	if err := statusError(response.StatusCode); err != nil {
		return fmt.Errorf("%s: status %d: %w", name, response.StatusCode, err)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, answerBytesMax)).Decode(answer); err != nil {
		return fmt.Errorf("%s: read answer: %w", name, ErrUnavailable)
	}
	return nil
}

func statusError(status int) error {
	switch {
	case status == http.StatusOK:
		return nil
	case status == http.StatusUnauthorized, status == http.StatusNotFound, status == http.StatusConflict:
		return ErrLost
	case status == http.StatusRequestEntityTooLarge:
		return ErrTooLarge
	case status >= 500, status == http.StatusTooManyRequests, status == http.StatusRequestTimeout:
		return ErrUnavailable
	default:
		return ErrRefused
	}
}

// WithoutURL takes the address out of an error from net/http. Addresses here are signed, and
// errors end up in logs.
func WithoutURL(err error) error {
	var urlError *url.Error
	if errors.As(err, &urlError) {
		return urlError.Err
	}
	return err
}
