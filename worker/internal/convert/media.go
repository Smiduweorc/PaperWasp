package convert

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
)

// Naming the demuxer stops ffmpeg from guessing the format. It could otherwise read a playlist, and
// open the files it names.
var demuxers = map[string]string{
	"mp4": "mov", "mov": "mov", "m4a": "mov",
	"mkv": "matroska", "webm": "matroska",
	"avi": "avi", "mp3": "mp3", "wav": "wav", "flac": "flac", "ogg": "ogg", "opus": "ogg",
	"ts": "mpegts", "flv": "flv", "wmv": "asf", "mpg": "mpeg", "3gp": "mov", "ogv": "ogg",
	"aac": "aac", "aiff": "aiff", "ac3": "ac3", "wma": "asf", "amr": "amr", "caf": "caf",
	"m4b": "mov", "mka": "matroska", "srt": "srt", "vtt": "webvtt", "ass": "ass",
}

var videoCodecs = map[string][]string{
	"mp4":  {"-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-movflags", "+faststart", "-f", "mp4"},
	"mkv":  {"-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-f", "matroska"},
	"mov":  {"-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-movflags", "+faststart", "-f", "mov"},
	"avi":  {"-c:v", "libx264", "-preset", "veryfast", "-c:a", "libmp3lame", "-f", "avi"},
	"ts":   {"-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-f", "mpegts"},
	"webm": {"-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "6", "-row-mt", "1", "-b:v", "0", "-c:a", "libopus", "-f", "webm"},
}

var audioCodecs = map[string][]string{
	"mp3":  {"-c:a", "libmp3lame", "-f", "mp3"},
	"wav":  {"-c:a", "pcm_s16le", "-rf64", "auto", "-f", "wav"},
	"flac": {"-c:a", "flac", "-f", "flac"},
	"ogg":  {"-c:a", "libvorbis", "-f", "ogg"},
	"opus": {"-c:a", "libopus", "-f", "opus"},
	"m4a":  {"-c:a", "aac", "-movflags", "+faststart", "-f", "ipod"},
	"aac":  {"-c:a", "aac", "-f", "adts"},
	"aiff": {"-c:a", "pcm_s16be", "-f", "aiff"},
	// AC-3 knows three sample rates.
	"ac3": {"-c:a", "ac3", "-ar", "48000", "-f", "ac3"},
	"wma": {"-c:a", "wmav2", "-f", "asf"},
}

// Lower is better and larger. The two codecs use different scales.
var (
	crfX264 = map[string]string{"small": "28", "balanced": "23", "high": "18"}
	crfVP9  = map[string]string{"small": "40", "balanced": "33", "high": "26"}
)

type mediaInfo struct {
	Streams []struct {
		Type        string `json:"codec_type"`
		Channels    int    `json:"channels"`
		Disposition struct {
			AttachedPicture int `json:"attached_pic"`
		} `json:"disposition"`
	} `json:"streams"`
	Format struct {
		Duration string `json:"duration"`
	} `json:"format"`
}

func (m mediaInfo) hasVideo() bool {
	for _, stream := range m.Streams {
		if stream.Type == "video" && stream.Disposition.AttachedPicture == 0 {
			return true
		}
	}
	return false
}

// audioChannels is that of the first audio stream, and 0 without one.
func (m mediaInfo) audioChannels() int {
	for _, stream := range m.Streams {
		if stream.Type == "audio" {
			return max(1, stream.Channels)
		}
	}
	return 0
}

func inspect(job Job) (mediaInfo, error) {
	output := head{limit: 1 << 20}
	err := tool{
		job:  job,
		path: "/usr/bin/ffprobe",
		args: []string{
			"-v", "error", "-protocol_whitelist", "file,pipe", "-f", demuxers[job.From],
			"-show_entries", "stream=codec_type,channels:stream_disposition=attached_pic:format=duration",
			"-of", "json", "file:" + InputPath(job.From),
		},
		stdout: &output,
	}.run()
	if err != nil {
		return mediaInfo{}, refused(err)
	}
	var info mediaInfo
	if err := json.Unmarshal(output.kept, &info); err != nil {
		return mediaInfo{}, fmt.Errorf("%w: ffprobe: %w", errInvalid, err)
	}
	return info, nil
}

func transcodeVideo(job Job) error {
	info, err := inspect(job)
	if err != nil {
		return err
	}
	if !info.hasVideo() {
		return fmt.Errorf("%w: it has no picture", errInvalid)
	}

	quality := job.Options.VideoQuality
	if quality == "" {
		quality = "balanced"
	}
	crf := crfX264[quality]
	if job.To == "webm" {
		crf = crfVP9[quality]
	}

	// Both codecs need even sizes with this pixel format.
	height := "trunc(ih/2)*2"
	if job.Options.MaxHeight != nil {
		height = fmt.Sprintf("trunc(min(ih,%d)/2)*2", max(2, *job.Options.MaxHeight))
	}
	args := []string{
		"-map", "0:V:0", "-map", "0:a:0?", "-sn", "-dn",
		"-vf", "scale=w=-2:h='" + height + "',format=yuv420p", "-crf", crf,
	}
	args = append(args, bitrate(job, info.audioChannels())...)
	return ffmpeg(job, info, append(args, videoCodecs[job.To]...))
}

func transcodeAudio(job Job) error {
	info, err := inspect(job)
	if err != nil {
		return err
	}
	if info.audioChannels() == 0 {
		return fmt.Errorf("%w: it has no sound", errInvalid)
	}
	args := []string{"-map", "0:a:0", "-vn", "-sn", "-dn"}
	if job.To != "wav" && job.To != "flac" && job.To != "aiff" {
		args = append(args, bitrate(job, info.audioChannels())...)
	}
	return ffmpeg(job, info, append(args, audioCodecs[job.To]...))
}

func animate(job Job) error {
	info, err := inspect(job)
	if err != nil {
		return err
	}
	if !info.hasVideo() {
		return fmt.Errorf("%w: it has no picture", errInvalid)
	}
	height := 480
	if job.Options.MaxHeight != nil {
		height = *job.Options.MaxHeight
	}
	// Each picture gets its own palette, so none of them wait in memory for the last one.
	filter := fmt.Sprintf("fps=10,scale=w=-1:h='min(ih,%d)',split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1", height)
	return ffmpeg(job, info, []string{"-map", "0:V:0", "-an", "-sn", "-dn", "-vf", filter, "-f", "gif"})
}

var subtitleCodecs = map[string][]string{
	"srt": {"-c:s", "srt", "-f", "srt"},
	"vtt": {"-c:s", "webvtt", "-f", "webvtt"},
	"ass": {"-c:s", "ass", "-f", "ass"},
}

// transcodeSubtitles reports no progress: a subtitle file has no length to measure against.
func transcodeSubtitles(job Job) error {
	return ffmpeg(job, mediaInfo{}, append([]string{"-map", "0:s:0"}, subtitleCodecs[job.To]...))
}

func bitrate(job Job, channels int) []string {
	if job.Options.AudioBitrate == nil || channels == 0 {
		return nil
	}
	kilobits := *job.Options.AudioBitrate
	switch job.To {
	case "opus", "webm": // Opus refuses more than this per channel.
		kilobits = min(kilobits, 256*channels)
	case "ogg":
		// Vorbis refuses rates outside a range that depends on the sample rate, so that is fixed.
		lowest := 32 * channels
		if channels == 2 {
			lowest = 48
		}
		kilobits = min(max(kilobits, lowest), 240*channels)
		return []string{"-ar", "48000", "-b:a", strconv.Itoa(kilobits) + "k"}
	}
	return []string{"-b:a", strconv.Itoa(kilobits) + "k"}
}

func ffmpeg(job Job, info mediaInfo, output []string) error {
	seconds, _ := strconv.ParseFloat(info.Format.Duration, 64)
	progressRead, progressWrite, err := os.Pipe()
	if err != nil {
		return err
	}
	defer progressRead.Close()
	done := make(chan struct{})
	go func() {
		defer close(done)
		relayProgress(progressRead, seconds)
	}()

	args := slices.Concat([]string{
		"-nostdin", "-hide_banner", "-loglevel", "warning", "-progress", "pipe:3",
		"-protocol_whitelist", "file,pipe", "-f", demuxers[job.From], "-i", "file:" + InputPath(job.From),
		"-threads", strconv.Itoa(job.Threads), "-max_muxing_queue_size", "4096",
	}, output, []string{"-y", "file:" + outputPath})
	err = tool{job: job, path: "/usr/bin/ffmpeg", args: args, extra: progressWrite}.run()
	progressWrite.Close()
	<-done
	if err != nil {
		return refused(err)
	}
	// A cut-off file can leave nothing to write, and ffmpeg still exits with 0.
	written, err := os.Stat(outputPath)
	if err == nil && written.Size() == 0 {
		return fmt.Errorf("%w: nothing in it could be converted", errInvalid)
	}
	return err
}

// The supervisor reads percentages from file 4.
const progressFD = 4

func relayProgress(source io.Reader, seconds float64) {
	target := os.NewFile(progressFD, "progress")
	last := 0
	lines := bufio.NewScanner(source)
	for lines.Scan() {
		value, found := bytes.CutPrefix(lines.Bytes(), []byte("out_time_us="))
		if !found || seconds <= 0 {
			continue
		}
		micros, err := strconv.ParseFloat(strings.TrimSpace(string(value)), 64)
		if err != nil {
			continue
		}
		if percent := int(min(100, micros/1e4/seconds)); percent > last {
			last = percent
			fmt.Fprintln(target, percent)
		}
	}
	io.Copy(io.Discard, source)
}
