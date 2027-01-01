package convert

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// LibreOffice picks a wrong filter for some endings, so each one is named.
var officeFilters = map[string]string{
	"docx": "docx:MS Word 2007 XML",
	"odt":  "odt:writer8",
	"html": "html:HTML (StarWriter):EmbedImages",
	"xlsx": "xlsx:Calc MS Excel 2007 XML",
	"ods":  "ods:calc8",
	// Comma, double quote, UTF-8, from row 1; the first sheet.
	"csv":  "csv:Text - txt - csv (StarCalc):44,34,76,1",
	"pptx": "pptx:Impress MS PowerPoint 2007 XML",
	"odp":  "odp:impress8",
}

func office(job Job) error {
	result, err := libreOffice(job, job.To)
	if err != nil {
		return err
	}
	return publish(result)
}

// officeText does not use LibreOffice's text export: 26.8 repeats a table cell without end in
// some documents. Pandoc reads DOCX and ODT; LibreOffice turns the older formats into DOCX.
func officeText(job Job) error {
	source, format := InputPath(job.From), job.From
	if job.From != "docx" && job.From != "odt" {
		var err error
		if source, err = libreOffice(job, "docx"); err != nil {
			return err
		}
		format = "docx"
	}
	err := tool{job: job, path: "/usr/bin/pandoc", args: []string{
		"--sandbox", "--from", format, "--to", "plain", "--wrap", "none", "--output", outputPath, source,
	}}.run()
	return refused(err)
}

// libreOffice returns the path of the converted file.
func libreOffice(job Job, to string) (string, error) {
	filter := officeFilters[to]
	if to == "pdf" {
		filter = "pdf:" + pdfFilter(job.From)
	}
	outputDir := TempDir + "/result"
	program := tool{
		job:  job,
		path: "/usr/lib/libreoffice/program/soffice.bin",
		args: []string{
			"--headless", "--norestore", "--nologo", "--nolockcheck", "--nodefault", "--nofirststartwizard",
			"-env:UserInstallation=file://" + TempDir + "/profile",
			"--convert-to", filter, "--outdir", outputDir, InputPath(job.From),
		},
		env: []string{"SAL_USE_VCLPLUGIN=svp"},
	}

	err := program.run()
	// With a new profile it may ask to be started again.
	const restart = 81
	var failure *toolError
	if errors.As(err, &failure) && failure.code == restart {
		err = program.run()
	}
	if errors.As(err, &failure) && strings.Contains(string(failure.output), "source file could not be loaded") {
		return "", refused(err)
	}
	if err != nil {
		return "", err
	}

	// Some versions exit with 0 even when they could not read the file.
	result := outputDir + "/input." + to
	if _, err := os.Stat(result); errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("%w: LibreOffice could not read it", errInvalid)
	}
	return result, nil
}

func pdfFilter(from string) string {
	switch from {
	case "xlsx", "xls", "ods":
		return "calc_pdf_Export"
	case "pptx", "ppt", "odp":
		return "impress_pdf_Export"
	default:
		return "writer_pdf_Export"
	}
}

func markup(job Job) error {
	formats := map[string]string{"md": "gfm", "html": "html", "rst": "rst", "org": "org", "tex": "latex", "docx": "docx", "odt": "odt", "txt": "plain"}
	result := TempDir + "/result." + job.To
	args := []string{
		// No reading of other files that the text refers to.
		"--sandbox",
		"--from", formats[job.From], "--to", formats[job.To], "--output", result, InputPath(job.From),
	}
	if job.To == "html" {
		// Without a title of its own, the page needs one to be valid.
		args = append(args, "--standalone", "--metadata", "pagetitle=Document")
	}
	err := tool{job: job, path: "/usr/bin/pandoc", args: args}.run()
	if err != nil {
		return refused(err)
	}
	return publish(result)
}

func pdfText(job Job) error {
	err := tool{job: job, path: "/usr/bin/pdftotext", args: []string{"-enc", "UTF-8", InputPath("pdf"), outputPath}}.run()
	return pdfError(err)
}

func pdfPages(job Job) error {
	dpi := 150
	if job.Options.DPI != nil {
		dpi = *job.Options.DPI
	}
	pagesDir := TempDir + "/pages"
	if err := os.Mkdir(pagesDir, 0o700); err != nil {
		return err
	}
	err := tool{job: job, path: "/usr/bin/pdftoppm", args: []string{
		"-" + job.To, "-r", strconv.Itoa(dpi), InputPath("pdf"), pagesDir + "/page",
	}}.run()
	if err != nil {
		return pdfError(err)
	}
	return zipFolder(pagesDir)
}

func pdfError(err error) error {
	var failure *toolError
	if errors.As(err, &failure) && strings.Contains(string(failure.output), "Incorrect password") {
		return fmt.Errorf("%w: the PDF needs a password", errEncrypted)
	}
	return refused(err)
}

// zipFolder stores the files without compressing them, because pictures already are.
func zipFolder(folder string) error {
	entries, err := os.ReadDir(folder)
	if err != nil {
		return err
	}
	if len(entries) == 0 {
		return fmt.Errorf("%w: the PDF has no pages", errInvalid)
	}
	output, err := os.Create(outputPath)
	if err != nil {
		return err
	}
	defer output.Close()

	archive := zip.NewWriter(output)
	// pdftoppm pads the numbers, so sorting by name is sorting by page.
	for _, name := range slices.Sorted(names(entries)) {
		if err := moveInto(archive, folder, name); err != nil {
			return fmt.Errorf("zip %s: %w", name, err)
		}
	}
	return errors.Join(archive.Close(), output.Close())
}

func names(entries []os.DirEntry) func(func(string) bool) {
	return func(yield func(string) bool) {
		for _, entry := range entries {
			if !yield(entry.Name()) {
				return
			}
		}
	}
}

func moveInto(archive *zip.Writer, folder, name string) error {
	path := filepath.Join(folder, name)
	source, err := os.Open(path)
	if err != nil {
		return err
	}
	defer source.Close()
	target, err := archive.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store, Modified: time.Now()})
	if err != nil {
		return err
	}
	if _, err := io.Copy(target, source); err != nil {
		return err
	}
	return os.Remove(path)
}

// publish puts a finished file where the supervisor looks for it.
func publish(result string) error {
	return os.Rename(result, outputPath)
}
