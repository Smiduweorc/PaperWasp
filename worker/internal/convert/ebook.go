package convert

import (
	"errors"
	"fmt"
	"strings"
)

// ebook uses Calibre. Its PDF output draws pages with Chromium.
func ebook(job Job) error {
	result := TempDir + "/result." + job.To
	err := tool{
		job:  job,
		path: "/usr/bin/ebook-convert",
		args: []string{InputPath(job.From), result},
		env: []string{
			"CALIBRE_CONFIG_DIRECTORY=" + TempDir + "/config",
			"CALIBRE_CACHE_DIRECTORY=" + TempDir + "/cache",
			"CALIBRE_TEMP_DIR=" + TempDir,
			"QT_QPA_PLATFORM=offscreen",
			// Chromium's own sandbox needs the user namespaces that ours forbids.
			"QTWEBENGINE_DISABLE_SANDBOX=1",
			"QTWEBENGINE_CHROMIUM_FLAGS=--no-sandbox --disable-gpu",
			"XDG_RUNTIME_DIR=" + TempDir,
		},
	}.run()

	var failure *toolError
	if errors.As(err, &failure) && strings.Contains(string(failure.output), "DRMError") {
		return fmt.Errorf("%w: the book has copy protection", errEncrypted)
	}
	if err != nil {
		return refused(err)
	}
	return publish(result)
}
