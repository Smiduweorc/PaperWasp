//go:build e2e

package e2e

import (
	"bytes"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"slices"
	"testing"

	"paperwasp/worker/internal/gateway"
)

func TestImageOptions(t *testing.T) {
	only(t, "image")
	number := func(value int) *int { return &value }
	no := false
	// 400 x 200 with an orientation tag that turns it, so people see 200 x 400.
	photo := fixture(t, "rotated.jpeg")
	cases := []struct {
		name          string
		options       gateway.Options
		width, height int
		author        bool
	}{
		{"none", gateway.Options{}, 200, 400, false},
		{"keep metadata", gateway.Options{StripMetadata: &no}, 200, 400, true},
		{"width", gateway.Options{MaxWidth: number(50)}, 50, 100, false},
		{"height", gateway.Options{MaxHeight: number(100)}, 50, 100, false},
		{"never enlarged", gateway.Options{MaxWidth: number(16384), MaxHeight: number(16384)}, 200, 400, false},
		{"one pixel", gateway.Options{MaxWidth: number(1), Quality: number(1)}, 1, 2, false},
	}
	for _, c := range cases {
		server := expect(t, photo, "jpeg", "jpeg", "completed", func(task *gateway.Task) { task.Options = c.options })
		config, _, err := image.DecodeConfig(bytes.NewReader(server.Result()))
		if err != nil {
			t.Fatal(c.name, err)
		}
		if config.Width != c.width || config.Height != c.height {
			t.Errorf("%s: %d x %d, want %d x %d", c.name, config.Width, config.Height, c.width, c.height)
		}
		if got := bytes.Contains(server.Result(), []byte("MARKER-ARTIST")); got != c.author {
			t.Errorf("%s: author in the result: %t", c.name, got)
		}
	}

	low := expect(t, photo, "jpeg", "webp", "completed", func(task *gateway.Task) { task.Options.Quality = number(1) })
	high := expect(t, photo, "jpeg", "webp", "completed", func(task *gateway.Task) { task.Options.Quality = number(100) })
	if len(low.Result()) >= len(high.Result()) {
		t.Errorf("quality 1 gives %d bytes, quality 100 gives %d", len(low.Result()), len(high.Result()))
	}
}

func TestMediaOptions(t *testing.T) {
	only(t, "media")
	input := fixture(t, "mov.mov")
	for _, kilobits := range []int{32, 320} {
		for _, to := range []string{"mp3", "ogg", "opus", "m4a", "wav", "flac", "mp4", "webm"} {
			expect(t, input, "mov", to, "completed", func(task *gateway.Task) { task.Options.AudioBitrate = &kilobits })
		}
	}
	for _, height := range []int{1, 121, 16_384} {
		for _, quality := range []string{"small", "balanced", "high"} {
			expect(t, input, "mov", "mkv", "completed", func(task *gateway.Task) {
				task.Options.MaxHeight, task.Options.VideoQuality = &height, quality
			})
		}
	}
}

func TestPageResolution(t *testing.T) {
	only(t, "document")
	var sizes []int
	for _, dpi := range []int{36, 150, 600} {
		server := expect(t, fixture(t, "pdf.pdf"), "pdf", "jpeg", "completed", func(task *gateway.Task) { task.Options.DPI = &dpi })
		sizes = append(sizes, len(server.Result()))
	}
	if !slices.IsSorted(sizes) {
		t.Errorf("sizes do not grow with the resolution: %v", sizes)
	}
}

func TestBlankDocument(t *testing.T) {
	only(t, "document")
	server := expect(t, []byte("[x]: y\n"), "md", "docx", "completed", nil)
	blank := server.Result()
	server = expect(t, blank, "docx", "txt", "completed", nil)
	if got := string(server.Result()); got != "\n" {
		t.Errorf("got %q, want one empty line", got)
	}
}
