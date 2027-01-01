package convert

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestContentDecides(t *testing.T) {
	cases := []struct {
		format, content string
		ok              bool
	}{
		{"png", "\x89PNG\r\n\x1a\n...", true},
		{"png", "\x89PNG", false},
		{"jpeg", "\x89PNG\r\n\x1a\n...", false},
		{"avif", "\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00avifmif1", true},
		{"heic", "\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00avifmif1", false},
		{"heic", "\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic", true},
		{"mp4", "\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic", false},
		{"mp4", "\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom", true},
		// The version number spells a brand, which must not count.
		{"avif", "\x00\x00\x00\x10ftypisomavif", false},
		{"mp4", "#EXTM3U\n", false},
		{"mov", "\x00\x00\x00\x08wide\x00\x00\x00\x00mdat", true},
		{"mp3", "\xff\xfb\x90\x00", true},
		{"mp3", "ffconcat version 1.0", false},
		{"pdf", "junk\n%PDF-1.7", true},
		{"svg", "<?xml version=\"1.0\"?><!-- x --><svg xmlns=\"http://www.w3.org/2000/svg\"/>", true},
		{"svg", "<html><svg/></html>", false},
		{"svg", "push graphic-context", false},
		{"fb2", "<FictionBook/>", true},
		{"md", "# Title", true},
		{"md", "", true},
		{"html", "%PDF-1.7", false},
		{"csv", "a\x00b", false},
		{"json", "\xff\xfe[\x00]\x00", true},
		{"docx", "PK\x03\x04", false},
		{"doc", "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", false},
		{"mobi", "BOOKMOBI", false},
		{"unknown", "x", false},
		{"rst", "Title\n=====\n", true},
		{"org", "%PDF-1.7", false},
		{"tex", "PK\x03\x04", false},
		{"tex", "\\section{a}\x00", false},
		{"ts", "G" + strings.Repeat("\x01", 187) + "G" + strings.Repeat("\x01", 187) + "G", true},
		{"ts", "GIF89a", false},
		{"flv", "FLV\x01\x05", true},
		{"wmv", "RIFF\x00\x00\x00\x00AVI ", false},
		{"mpg", "\x00\x00\x01\xba\x44", true},
		{"aiff", "FORM\x00\x00\x00\x00AIFC", true},
		{"aiff", "FORM\x00\x00\x00\x008SVX", false},
		{"amr", "#!AMR\n", true},
		{"vtt", "\xef\xbb\xbfWEBVTT\n", true},
		{"vtt", "#EXTM3U\n", false},
		{"ass", "[Script Info]\n", true},
		{"ass", "ffconcat version 1.0", false},
		{"srt", "a\x00b", false},
		{"srt", "", false},
		{"srt", "1\n00:00:00,000 --> 00:00:01,000\nHi\n", true},
		{"vtt", "\xff\xfeW\x00E\x00B\x00V\x00T\x00T\x00", true},
	}
	for _, c := range cases {
		path := filepath.Join(t.TempDir(), "input")
		if err := os.WriteFile(path, []byte(c.content), 0o600); err != nil {
			t.Fatal(err)
		}
		err := checkType(path, c.format)
		if c.ok && err != nil {
			t.Errorf("%s %q: %v", c.format, c.content, err)
		}
		if !c.ok && !errors.Is(err, errInvalid) {
			t.Errorf("%s %q: got %v", c.format, c.content, err)
		}
	}
}
