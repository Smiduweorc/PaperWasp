package convert

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"

	"github.com/richardlehane/mscfb"
	"golang.org/x/net/html/charset"
)

const (
	headBytes = 64 << 10
	// PDF readers accept a header that starts within this distance.
	pdfHeaderWithin = 1024

	zipEntriesMax  = 20_000
	zipUnpackedMax = 2 << 30
	zipTextMax     = 4 << 20
	xmlTokensMax   = 1000
)

// checkType compares the content with the claimed format. A file that is another format, or
// is damaged at its very start, gives errInvalid.
func checkType(path, format string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	start := make([]byte, headBytes)
	count, err := io.ReadFull(file, start)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return err
	}
	start = start[:count]

	return matches(file, info.Size(), start, format)
}

func matches(file *os.File, size int64, start []byte, format string) error {
	var ok bool
	switch format {
	case "docx", "xlsx", "pptx":
		return checkOffice(file, size, start, format)
	case "odt", "ods", "odp":
		return checkOpenDocument(file, size, format)
	case "epub":
		return checkEpub(file, size)
	case "doc", "xls", "ppt":
		return checkOldOffice(file, start, format)
	case "mobi", "azw3":
		return checkMobi(file, start)
	case "svg":
		ok = xmlRoot(file) == "svg"
	case "fb2":
		ok = xmlRoot(file) == "FictionBook"
	case "html", "md", "rst", "org", "tex", "json", "yaml", "toml", "csv", "xml":
		ok = isText(start)
	case "srt":
		ok = isText(start) && holds(start, "-->")
	case "tsv", "jsonl":
		ok = isText(start)
	case "vtt":
		ok = isText(start) && holds(start, "WEBVTT")
	case "ass":
		ok = isText(start) && holds(start, "[Script Info]")
	case "mkv", "webm", "mka":
		ok = bytes.HasPrefix(start, []byte("\x1a\x45\xdf\xa3"))
	default:
		ok = hasMagic(start, format)
	}
	if !ok {
		return fmt.Errorf("%w: the content is not %s", errInvalid, format)
	}
	return nil
}

func hasMagic(start []byte, format string) bool {
	at := func(offset int, magic string) bool {
		return len(start) >= offset && bytes.HasPrefix(start[offset:], []byte(magic))
	}
	switch format {
	case "png":
		return at(0, "\x89PNG\r\n\x1a\n")
	case "jpeg":
		return at(0, "\xff\xd8\xff")
	case "gif":
		return at(0, "GIF87a") || at(0, "GIF89a")
	case "webp":
		return at(0, "RIFF") && at(8, "WEBP")
	case "tiff":
		return at(0, "II*\x00") || at(0, "MM\x00*") || at(0, "II+\x00") || at(0, "MM\x00+")
	case "bmp":
		return at(0, "BM")
	case "avif":
		return hasBrand(start, "avif", "avis")
	case "heic":
		return hasBrand(start, "heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1") && !hasBrand(start, "avif", "avis")
	case "pdf":
		return bytes.Contains(start[:min(len(start), pdfHeaderWithin)], []byte("%PDF-"))
	case "rtf":
		return at(0, `{\rtf`)
	case "avi":
		return at(0, "RIFF") && at(8, "AVI ")
	case "wav":
		return (at(0, "RIFF") || at(0, "RF64")) && at(8, "WAVE")
	case "flac":
		// Some taggers put an ID3 block first.
		return at(0, "fLaC") || at(0, "ID3")
	case "ogg", "opus", "ogv":
		return at(0, "OggS")
	case "ts":
		// Every packet of 188 bytes starts with the same one.
		return at(0, "G") && at(188, "G") && at(376, "G")
	case "flv":
		return at(0, "FLV\x01")
	case "wmv", "wma":
		return at(0, "\x30\x26\xb2\x75\x8e\x66\xcf\x11")
	case "mpg":
		return at(0, "\x00\x00\x01\xba")
	case "aac":
		return at(0, "ID3") || at(0, "\xff\xf1") || at(0, "\xff\xf9")
	case "aiff":
		return at(0, "FORM") && (at(8, "AIFF") || at(8, "AIFC"))
	case "ac3":
		return at(0, "\x0b\x77")
	case "amr":
		return at(0, "#!AMR")
	case "caf":
		return at(0, "caff")
	case "mp3":
		return at(0, "ID3") || (len(start) > 1 && start[0] == 0xff && start[1]&0xe0 == 0xe0)
	case "mp4", "mov", "m4a", "m4b", "3gp":
		// QuickTime files from before the "ftyp" box start with one of the others.
		isImage := hasBrand(start, "avif", "avis", "heic", "heix", "mif1")
		return !isImage && (at(4, "ftyp") || at(4, "moov") || at(4, "mdat") || at(4, "wide") || at(4, "free") || at(4, "skip"))
	}
	return false
}

// hasBrand looks through the brands of an ISO media file: the major one and the list after it.
func hasBrand(start []byte, wanted ...string) bool {
	if len(start) < 16 || string(start[4:8]) != "ftyp" {
		return false
	}
	end := min(uint64(binary.BigEndian.Uint32(start)), uint64(len(start)))
	for offset := uint64(8); offset+4 <= end; offset += 4 {
		// Bytes 12 to 16 are a version number.
		if offset != 12 && slices.Contains(wanted, string(start[offset:offset+4])) {
			return true
		}
	}
	return false
}

// isText refuses the formats that people rename by accident, all of which hold zero bytes or
// a known start. UTF-16 text has zero bytes too, and starts with a byte order mark.
func isText(start []byte) bool {
	if bytes.HasPrefix(start, []byte("\xff\xfe")) || bytes.HasPrefix(start, []byte("\xfe\xff")) {
		return true
	}
	for _, magic := range []string{"%PDF-", `{\rtf`, "PK\x03\x04", "\xff\xd8\xff", "GIF8", "\x1f\x8b"} {
		if bytes.HasPrefix(start, []byte(magic)) {
			return false
		}
	}
	return !bytes.Contains(start, []byte{0})
}

// holds looks for ASCII text, which UTF-16 spreads out with zero bytes.
func holds(start []byte, wanted string) bool {
	if bytes.HasPrefix(start, []byte("\xff\xfe")) || bytes.HasPrefix(start, []byte("\xfe\xff")) {
		start = bytes.ReplaceAll(start, []byte{0}, nil)
	}
	return bytes.Contains(start, []byte(wanted))
}

// xmlRoot returns the name of the first element, or "" if the file is not XML.
func xmlRoot(file io.ReadSeeker) string {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return ""
	}
	decoder := xml.NewDecoder(io.LimitReader(file, headBytes))
	decoder.CharsetReader = charset.NewReaderLabel
	for range xmlTokensMax {
		token, err := decoder.RawToken()
		if err != nil {
			return ""
		}
		if element, ok := token.(xml.StartElement); ok {
			return element.Name.Local
		}
	}
	return ""
}

func openZip(file io.ReaderAt, size int64) (*zip.Reader, error) {
	archive, err := zip.NewReader(file, size)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errInvalid, err)
	}
	if len(archive.File) > zipEntriesMax {
		return nil, fmt.Errorf("%w: %d files inside", errInvalid, len(archive.File))
	}
	// A wrong size in the header does no harm, because the memory and disk limits still hold.
	unpacked := uint64(0)
	for _, entry := range archive.File {
		unpacked += min(entry.UncompressedSize64, zipUnpackedMax)
		if unpacked >= zipUnpackedMax {
			return nil, fmt.Errorf("%w: unpacks to more than %d bytes", errInvalid, zipUnpackedMax)
		}
	}
	return archive, nil
}

// zipText returns "" if there is no such file inside.
func zipText(archive *zip.Reader, name string) string {
	entry, err := archive.Open(name)
	if err != nil {
		return ""
	}
	defer entry.Close()
	text, err := io.ReadAll(io.LimitReader(entry, zipTextMax))
	if err != nil {
		return ""
	}
	return string(text)
}

// Documents with macros have other content types and are refused here, whatever their name.
var officeContentTypes = map[string]string{
	"docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
	"xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
	"pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
}

func checkOffice(file *os.File, size int64, start []byte, format string) error {
	if bytes.HasPrefix(start, compoundMagic) {
		if streams, err := compoundStreams(file); err == nil && slices.Contains(streams, "EncryptedPackage") {
			return fmt.Errorf("%w: the document needs a password", errEncrypted)
		}
	}
	archive, err := openZip(file, size)
	if err != nil {
		return err
	}
	if !strings.Contains(zipText(archive, "[Content_Types].xml"), officeContentTypes[format]) {
		return fmt.Errorf("%w: the content is not %s", errInvalid, format)
	}
	return nil
}

var openDocumentTypes = map[string]string{
	"odt": "application/vnd.oasis.opendocument.text",
	"ods": "application/vnd.oasis.opendocument.spreadsheet",
	"odp": "application/vnd.oasis.opendocument.presentation",
}

func checkOpenDocument(file *os.File, size int64, format string) error {
	archive, err := openZip(file, size)
	if err != nil {
		return err
	}
	if strings.TrimSpace(zipText(archive, "mimetype")) != openDocumentTypes[format] {
		return fmt.Errorf("%w: the content is not %s", errInvalid, format)
	}
	if strings.Contains(zipText(archive, "META-INF/manifest.xml"), "encryption-data") {
		return fmt.Errorf("%w: the document needs a password", errEncrypted)
	}
	return nil
}

func checkEpub(file *os.File, size int64) error {
	archive, err := openZip(file, size)
	if err != nil {
		return err
	}
	if zipText(archive, "META-INF/container.xml") == "" {
		return fmt.Errorf("%w: the content is not epub", errInvalid)
	}
	return nil
}

var compoundMagic = []byte("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")

func compoundStreams(file io.ReaderAt) ([]string, error) {
	document, err := mscfb.New(file)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(document.File))
	for _, entry := range document.File {
		names = append(names, entry.Name)
	}
	return names, nil
}

func checkOldOffice(file *os.File, start []byte, format string) error {
	wrong := fmt.Errorf("%w: the content is not %s", errInvalid, format)
	if !bytes.HasPrefix(start, compoundMagic) {
		return wrong
	}
	document, err := mscfb.New(file)
	if err != nil {
		return fmt.Errorf("%w: %w", errInvalid, err)
	}

	streams := map[string][]string{
		"doc": {"WordDocument"}, "xls": {"Workbook", "Book"}, "ppt": {"PowerPoint Document"},
	}
	for _, entry := range document.File {
		if !slices.Contains(streams[format], entry.Name) || len(entry.Path) > 0 {
			continue
		}
		content := make([]byte, headBytes)
		count, err := io.ReadFull(entry, content)
		if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
			return fmt.Errorf("%w: %w", errInvalid, err)
		}
		if oldOfficeEncrypted(content[:count], format) {
			return fmt.Errorf("%w: the document needs a password", errEncrypted)
		}
		return nil
	}
	return wrong
}

func oldOfficeEncrypted(content []byte, format string) bool {
	switch format {
	case "doc":
		// [MS-DOC] FibBase: bit fEncrypted of the flags at offset 10.
		return len(content) > 11 && content[11]&0x01 != 0
	case "xls":
		return hasFilePass(content)
	}
	return false
}

// hasFilePass walks the [MS-XLS] records at the start of the workbook, where FilePass must be.
func hasFilePass(content []byte) bool {
	const filePass = 0x2f
	for range 50 {
		if len(content) < 4 {
			return false
		}
		if binary.LittleEndian.Uint16(content) == filePass {
			return true
		}
		length := 4 + int(binary.LittleEndian.Uint16(content[2:]))
		content = content[min(length, len(content)):]
	}
	return false
}

func checkMobi(file io.ReaderAt, start []byte) error {
	const typeOffset, firstRecordOffset = 60, 78
	if len(start) < firstRecordOffset+4 || (string(start[typeOffset:typeOffset+8]) != "BOOKMOBI" && string(start[typeOffset:typeOffset+8]) != "TEXtREAd") {
		return fmt.Errorf("%w: the content is not a Kindle book", errInvalid)
	}
	// PalmDOC header: compression, unused, text length, record count, record size, encryption.
	header := make([]byte, 14)
	record := int64(binary.BigEndian.Uint32(start[firstRecordOffset:]))
	if _, err := file.ReadAt(header, record); err != nil {
		return fmt.Errorf("%w: cut off", errInvalid)
	}
	if binary.BigEndian.Uint16(header[12:]) != 0 {
		return fmt.Errorf("%w: the book has copy protection", errEncrypted)
	}
	return nil
}
