//go:build e2e

package e2e

import (
	"archive/zip"
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"image"
	"image/jpeg"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"paperwasp/worker/internal/fake"
	"paperwasp/worker/internal/gateway"
)

const marker = "MARKER-FROM-ANOTHER-FILE"

func only(t *testing.T, wanted ...string) {
	for _, name := range wanted {
		if name == family {
			return
		}
	}
	t.Skip("not for", family)
}

// bombMark stands for 900 MB of the letter a in the content for [files].
const bombMark = "{bomb}"

func files(t testing.TB, content map[string]string) []byte {
	var output bytes.Buffer
	archive := zip.NewWriter(&output)
	for name, text := range content {
		file, err := archive.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		before, after, bomb := strings.Cut(text, bombMark)
		io.WriteString(file, before)
		if bomb {
			for range 900 {
				io.WriteString(file, strings.Repeat("a", 1<<20))
			}
		}
		if _, err := io.WriteString(file, after); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}

func odt(t testing.TB, body string) []byte {
	return files(t, map[string]string{
		"mimetype":              "application/vnd.oasis.opendocument.text",
		"META-INF/manifest.xml": `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`,
		"content.xml": `<?xml version="1.0"?><office:document-content office:version="1.2" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"><office:body><office:text>` +
			body + `</office:text></office:body></office:document-content>`,
	})
}

// reference is a file that points at another file or at a web address.
type reference struct {
	family, from, to string
	input            func(address string) []byte
	want             []string
}

func references(t *testing.T, secret string) []reference {
	return []reference{
		{"image", "svg", "png", func(a string) []byte {
			return []byte(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xi="http://www.w3.org/2001/XInclude" width="50" height="50"><image xlink:href="` + a + `" width="50" height="50"/><xi:include href="` + a + `" parse="text"/><style>@import url("` + a + `");</style></svg>`)
		}, []string{"completed"}},
		{"image", "svg", "png", func(a string) []byte {
			return []byte(`<!DOCTYPE svg [<!ENTITY x SYSTEM "` + a + `">]><svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><text y="20">&x;</text></svg>`)
		}, []string{"completed", "invalid invalid_input"}},
		{"image", "bmp", "png", func(a string) []byte {
			return []byte("BM push graphic-context\nviewbox 0 0 9 9\nimage over 0,0 9,9 '" + a + "'\npop graphic-context")
		}, []string{"invalid invalid_input"}},
		{"document", "html", "docx", func(a string) []byte {
			return []byte(`<h1>x</h1><img src="` + a + `"><iframe src="` + a + `"></iframe><link rel="stylesheet" href="` + a + `">`)
		}, []string{"completed"}},
		{"document", "md", "odt", func(a string) []byte {
			return []byte("![x](" + a + ")\n\n```{=opendocument}\nx\n```\n\n\\include{" + a + "}\n")
		}, []string{"completed"}},
		{"document", "rst", "html", func(a string) []byte {
			return []byte("x\n\n.. include:: " + a + "\n\n.. image:: " + a + "\n")
		}, []string{"completed", "invalid invalid_input"}},
		{"document", "rst", "docx", func(a string) []byte {
			return []byte("x\n\n.. csv-table:: t\n   :file: " + a + "\n\n.. raw:: html\n   :file: " + a + "\n")
		}, []string{"completed", "invalid invalid_input"}},
		{"document", "org", "odt", func(a string) []byte {
			return []byte("#+SETUPFILE: " + a + "\n#+INCLUDE: \"" + a + "\"\n* x\n[[" + a + "]]\n")
		}, []string{"completed"}},
		{"document", "tex", "docx", func(a string) []byte {
			path := strings.TrimPrefix(a, "file://")
			return []byte(`\documentclass{article}\begin{document}x \input{` + path + `}\include{` + path + `}\verbatiminput{` + path + `}\lstinputlisting{` + path + `}\includegraphics{` + a + `}\immediate\write18{cat ` + path + `}\end{document}`)
		}, []string{"completed"}},
		{"document", "odt", "pdf", func(a string) []byte {
			return odt(t, `<text:section text:name="s"><text:section-source xlink:href="`+a+`" xlink:type="simple"/></text:section><text:p>x<draw:frame svg:width="2cm" svg:height="2cm"><draw:image xlink:href="`+a+`" xlink:type="simple"/></draw:frame></text:p>`)
		}, []string{"completed"}},
		{"document", "rtf", "txt", func(a string) []byte {
			return []byte(`{\rtf1 x {\field{\*\fldinst INCLUDETEXT "` + a + `"}{\fldrslt y}}{\field{\*\fldinst INCLUDEPICTURE "` + a + `"}{\fldrslt z}}}`)
		}, []string{"completed"}},
		{"media", "mp4", "mkv", func(a string) []byte {
			return []byte("#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n" + a + "\n#EXT-X-ENDLIST\n")
		}, []string{"invalid invalid_input"}},
		{"media", "mp3", "wav", func(a string) []byte {
			return []byte("ffconcat version 1.0\nfile '" + a + "'\n")
		}, []string{"invalid invalid_input"}},
		// Passes the type check, and is a playlist all the same.
		{"media", "mp3", "wav", func(a string) []byte {
			return []byte("ID3\n#EXTM3U\n#EXTINF:1,\n" + a + "\n")
		}, []string{"invalid invalid_input"}},
		// Playlists under the names of formats whose check is loose or absent.
		{"media", "aac", "wav", func(a string) []byte {
			return []byte("ID3\n#EXTM3U\n#EXTINF:1,\n" + a + "\n")
		}, []string{"invalid invalid_input"}},
		{"media", "srt", "vtt", func(a string) []byte {
			return []byte("ffconcat version 1.0\nfile '" + a + "'\n")
		}, []string{"invalid invalid_input", "completed"}},
		{"ebook", "epub", "txt", func(a string) []byte {
			return files(t, map[string]string{
				"mimetype":               "application/epub+zip",
				"META-INF/container.xml": `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="a.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
				"a.opf":                  `<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title><dc:identifier id="i">1</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="../../../../../..` + secret + `" media-type="text/plain"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
				"a.xhtml":                `<!DOCTYPE html [<!ENTITY e SYSTEM "` + a + `">]><html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title><link rel="stylesheet" href="` + a + `"/></head><body><p>x &e;</p><img src="` + a + `"/><iframe src="` + a + `"/></body></html>`,
			})
		}, []string{"completed", "invalid invalid_input"}},
		{"data", "xml", "json", func(a string) []byte {
			return []byte(`<!DOCTYPE a [<!ENTITY x SYSTEM "` + a + `">]><a>&x;</a>`)
		}, []string{"invalid invalid_input"}},
		{"data", "xml", "json", func(a string) []byte {
			return []byte(`<!DOCTYPE a SYSTEM "` + a + `"><a xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="` + a + `" parse="text"/></a>`)
		}, []string{"completed"}},
	}
}

// Files that name another file or an address. The file is readable for this user and the
// address answers, so only the sandbox and the converters' settings are in the way.
func TestReferencesAreNotFollowed(t *testing.T) {
	var hits atomic.Int32
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		fmt.Fprint(w, marker)
	}))
	defer web.Close()
	secret := "/scratch/secret.txt"
	if err := os.WriteFile(secret, []byte(marker), 0o644); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(secret)

	for _, c := range references(t, secret) {
		if c.family != family {
			continue
		}
		for _, address := range []string{web.URL + "/x", "file://" + secret} {
			outcome, server := convert(t, c.input(address), c.from, c.to, nil)
			if !strings.Contains("|"+strings.Join(c.want, "|")+"|", "|"+outcome+"|") {
				t.Errorf("%s to %s: got %q, want one of %q\n%s", c.from, c.to, outcome, c.want, detail(server, t))
			}
			if bytes.Contains(server.Result(), []byte(marker)) || strings.Contains(detail(server, t), marker) {
				t.Errorf("%s to %s: the other file is in the result", c.from, c.to)
			}
			name := fmt.Sprintf("reference-%s-%d.%s", c.from, len(address), c.to)
			os.WriteFile(filepath.Join(os.Getenv("OUT"), name), server.Result(), 0o644)
		}
	}
	if hits.Load() != 0 {
		t.Errorf("%d requests left the sandbox", hits.Load())
	}
}

// bombPNG is a few kilobytes that decode to width x height black pixels.
func bombPNG(width, height uint32) []byte {
	chunk := func(name string, body []byte) []byte {
		var out bytes.Buffer
		binary.Write(&out, binary.BigEndian, uint32(len(body)))
		out.WriteString(name)
		out.Write(body)
		binary.Write(&out, binary.BigEndian, crc32.ChecksumIEEE(append([]byte(name), body...)))
		return out.Bytes()
	}
	header := binary.BigEndian.AppendUint32(nil, width)
	header = binary.BigEndian.AppendUint32(header, height)
	header = append(header, 8, 2, 0, 0, 0)

	var body bytes.Buffer
	packer, _ := zlib.NewWriterLevel(&body, zlib.BestCompression)
	row := make([]byte, 1+3*int(width))
	for range height {
		packer.Write(row)
	}
	packer.Close()
	return bytes.Join([][]byte{[]byte("\x89PNG\r\n\x1a\n"), chunk("IHDR", header), chunk("IDAT", body.Bytes()), chunk("IEND", nil)}, nil)
}

func small(seconds int, memoryBytes, outputBytes int64) func(*gateway.Task) {
	return func(task *gateway.Task) {
		task.Limits = gateway.Limits{Seconds: seconds, MemoryBytes: memoryBytes, OutputBytes: outputBytes}
	}
}

func TestBombs(t *testing.T) {
	const megabyte = 1 << 20
	limits := small(20, 512*megabyte, 64*megabyte)
	switch family {
	case "image":
		outcome, _ := convert(t, bombPNG(30_000, 30_000), "png", "png", limits)
		t.Log("900 megapixels:", outcome)
	case "document":
		xml := `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>` + bombMark + `</w:t></w:r></w:p></w:body></w:document>`
		bomb := files(t, map[string]string{
			"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
			"_rels/.rels":         `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
			"word/document.xml":   xml,
		})
		outcome, server := convert(t, bomb, "docx", "pdf", limits)
		t.Logf("DOCX of %d bytes with 900 MB inside: %s: %s", len(bomb), outcome, detail(server, t))
		if outcome == "completed" {
			t.Error("the bomb went through")
		}
		doubled := files(t, map[string]string{"a": xml, "b": xml, "c": xml, "[Content_Types].xml": "x"})
		expect(t, doubled, "docx", "pdf", "invalid invalid_input", limits)
		macros, previous := `\def\a{xxxxxxxxxx}`, "a"
		for level := 'b'; level <= 'm'; level++ {
			macros += fmt.Sprintf(`\def\%c{%s}`, level, strings.Repeat(`\`+previous, 10))
			previous = string(level)
		}
		expect(t, []byte(macros+`\m`), "tex", "txt", "failed out_of_memory", limits)
	case "data":
		laughs := "a: &a [x,x,x,x,x,x,x,x,x,x]\n"
		for level := 'b'; level <= 'j'; level++ {
			previous := strings.TrimSuffix(strings.Repeat(fmt.Sprintf("*%c,", level-1), 10), ",")
			laughs += fmt.Sprintf("%c: &%c [%s]\n", level, level, previous)
		}
		roomy := small(60, 2048*megabyte, 64*megabyte)
		expect(t, []byte(laughs), "yaml", "json", "invalid invalid_input", roomy)
		expect(t, []byte("a: &a [*a]"), "yaml", "json", "invalid invalid_input", roomy)
		expect(t, []byte(strings.Repeat("[", 5_000_000)), "json", "yaml", "invalid invalid_input", roomy)
		expect(t, []byte(strings.Repeat("<a>", 1_000_000)), "xml", "json", "invalid invalid_input", roomy)
		expect(t, []byte("a = "+strings.Repeat("[", 1_000_000)), "toml", "json", "invalid invalid_input", roomy)
		expect(t, []byte(strings.Repeat("[", 1_000_000)), "yaml", "json", "invalid invalid_input", roomy)
		expect(t, []byte(`<!DOCTYPE a [<!ENTITY b "bb"><!ENTITY c "&b;&b;">]><a>&c;</a>`), "xml", "json", "invalid invalid_input", roomy)
	default:
		t.Skip()
	}
}

// noiseJPEG is large because noise does not compress.
func noiseJPEG(t *testing.T) []byte {
	t.Helper()
	picture := image.NewRGBA(image.Rect(0, 0, 3000, 2000))
	source := rand.New(rand.NewPCG(1, 2))
	for i := range picture.Pix {
		picture.Pix[i] = byte(source.Uint32())
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, picture, nil); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// longVideo takes several seconds to convert, so that it can be stopped half way.
func longVideo(t *testing.T) []byte {
	t.Helper()
	name := filepath.Join(t.TempDir(), "long.mp4")
	command := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=30",
		"-pix_fmt", "yuv420p", name)
	if out, err := command.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	content, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	return content
}

func TestLimits(t *testing.T) {
	const megabyte = 1 << 20
	type limited struct {
		from, to, want string
		input          []byte
		change         func(*gateway.Task)
	}
	whole := func(name string) []byte { return fixture(t, name+"."+name) }
	var cases []limited
	switch family {
	case "image":
		noise := noiseJPEG(t)
		cases = []limited{
			{"png", "webp", "failed timeout", bombPNG(16_000, 16_000), small(1, 2048*megabyte, 1024*megabyte)},
			{"jpeg", "png", "failed output_too_large", noise, small(60, 2048*megabyte, megabyte)},
			{"jpeg", "avif", "failed out_of_memory", noise, small(60, 100*megabyte, 1024*megabyte)},
		}
	case "document":
		cases = []limited{
			{"pdf", "png", "failed timeout", whole("pdf"), func(task *gateway.Task) {
				small(1, 2048*megabyte, 1024*megabyte)(task)
				dpi := 600
				task.Options.DPI = &dpi
			}},
			{"docx", "pdf", "failed output_too_large", whole("docx"), small(60, 2048*megabyte, 10_000)},
			{"docx", "pdf", "failed out_of_memory", whole("docx"), small(60, 24*megabyte, 1024*megabyte)},
			{"pdf", "png", "failed output_too_large", whole("pdf"), small(60, 2048*megabyte, 30_000)},
			{"md", "docx", "failed output_too_large", whole("md"), small(60, 2048*megabyte, 5_000)},
		}
	case "media":
		long := longVideo(t)
		cases = []limited{
			{"mp4", "webm", "failed timeout", long, small(2, 2048*megabyte, 1024*megabyte)},
			{"mp4", "mkv", "failed output_too_large", long, small(60, 2048*megabyte, 100_000)},
			{"mp4", "mkv", "failed out_of_memory", long, small(60, 40*megabyte, 1024*megabyte)},
		}
	case "ebook":
		cases = []limited{
			{"epub", "pdf", "failed timeout", whole("epub"), small(1, 2048*megabyte, 1024*megabyte)},
			{"epub", "mobi", "failed output_too_large", whole("epub"), small(60, 2048*megabyte, 5_000)},
			{"epub", "pdf", "failed out_of_memory", whole("epub"), small(60, 64*megabyte, 1024*megabyte)},
		}
	case "data":
		rows := []byte("a,b\n" + strings.Repeat("1,2\n", 1_500_000))
		cases = []limited{
			{"csv", "json", "failed timeout", rows, small(1, 2048*megabyte, 1024*megabyte)},
			{"csv", "json", "failed output_too_large", rows, small(60, 2048*megabyte, megabyte)},
			{"csv", "json", "failed out_of_memory", rows, small(60, 128*megabyte, 1024*megabyte)},
		}
	}
	for _, c := range cases {
		t.Run(c.want, func(t *testing.T) {
			start := time.Now()
			server := expect(t, c.input, c.from, c.to, c.want, c.change)
			t.Logf("%s after %d ms: %s", c.want, time.Since(start).Milliseconds(), strings.TrimSpace(detail(server, t)))
		})
	}
}

func TestEncrypted(t *testing.T) {
	only(t, "document")
	expect(t, fixture(t, "encrypted.pdf"), "pdf", "txt", "invalid encrypted_input", nil)
	expect(t, fixture(t, "encrypted.pdf"), "pdf", "png", "invalid encrypted_input", nil)
	for _, format := range []string{"docx", "odt", "doc", "xls", "xlsx"} {
		expect(t, fixture(t, "encrypted."+format), format, "pdf", "invalid encrypted_input", nil)
	}
}

func TestCancelAndLostLeaseStopTheConverter(t *testing.T) {
	only(t, "media")
	long := longVideo(t)
	start := time.Now()
	_, server := convert(t, long, "mp4", "webm", nil)
	whole := time.Since(start)
	if progress := server.Progress(); len(progress) < 2 || progress[len(progress)-1] <= progress[0] {
		t.Errorf("progress does not rise: %v", progress)
	}

	stops := map[string]func(*fake.Server){
		"failed": func(server *fake.Server) { server.Cancel = true },
		"none":   func(server *fake.Server) { server.Status["heartbeat"], server.FailTimes["heartbeat"] = 409, -1 },
	}
	for want, stop := range stops {
		start := time.Now()
		server := fake.New(t, long, "mp4", "webm")
		stop(server)
		if outcome := run(t, server); outcome != want {
			t.Errorf("got %q, want %q", outcome, want)
		}
		if took := time.Since(start); took > 2*time.Second || took > whole/2 {
			t.Errorf("%s: took %s, the whole conversion %s", want, took, whole)
		}
	}
}
