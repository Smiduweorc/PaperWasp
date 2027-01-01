package convert

import (
	"fmt"
	"strconv"
	"strings"
)

// picture uses libvips. Its savers go by the ending, so the result is renamed afterwards.
func picture(job Job) error {
	source := InputPath(job.From) + loadOptions(job)
	result := TempDir + "/result." + job.To
	target := result + saveOptions(job)

	args := []string{"autorot", source, target}
	if job.Options.MaxWidth != nil || job.Options.MaxHeight != nil {
		args = []string{
			"thumbnail", source, target, strconv.Itoa(orUnlimited(job.Options.MaxWidth)),
			"--height", strconv.Itoa(orUnlimited(job.Options.MaxHeight)),
			"--size", "down",
		}
	}

	env := []string{
		"VIPS_CONCURRENCY=" + strconv.Itoa(job.Threads),
		// Holds a policy that lets ImageMagick read BMP and nothing else.
		"MAGICK_CONFIGURE_PATH=/usr/local/share/paperwasp/magick",
	}
	// libvips marks its SVG and ImageMagick loaders as untrusted. Only these two formats need them.
	if job.From != "svg" && job.From != "bmp" {
		env = append(env, "VIPS_BLOCK_UNTRUSTED=1")
	}
	if err := (tool{job: job, path: "/usr/bin/vips", args: args, env: env}).run(); err != nil {
		return refused(err)
	}
	return publish(result)
}

// The largest coordinate in libvips.
const pixelsUnlimited = 10_000_000

func orUnlimited(pixels *int) int {
	if pixels == nil {
		return pixelsUnlimited
	}
	return *pixels
}

func loadOptions(job Job) string {
	options := []string{"fail_on=error"}
	animated := (job.From == "gif" || job.From == "webp") && (job.To == "gif" || job.To == "webp")
	// All frames, or all pages. Other targets hold one picture and get the first.
	if animated || (job.From == "tiff" && job.To == "tiff") {
		options = append(options, "n=-1")
	}
	return "[" + strings.Join(options, ",") + "]"
}

func saveOptions(job Job) string {
	// Colours change without the ICC profile, and it says nothing about who or where.
	options := []string{"keep=icc"}
	if strip := job.Options.StripMetadata; strip != nil && !*strip {
		options = []string{"keep=all"}
	}

	switch job.To {
	case "jpeg":
		options = append(options, "background=255")
	case "tiff":
		options = append(options, "compression=deflate", "predictor=horizontal")
	case "avif":
		options = append(options, "effort=2")
	}
	if quality := job.Options.Quality; quality != nil && (job.To == "jpeg" || job.To == "webp" || job.To == "avif") {
		options = append(options, fmt.Sprintf("Q=%d", *quality))
	}
	return "[" + strings.Join(options, ",") + "]"
}
