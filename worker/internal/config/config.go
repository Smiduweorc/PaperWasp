// Package config reads the worker's settings from the environment, once, at start.
package config

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"slices"
	"strconv"
	"time"
)

// Config holds every setting. Build one with [Load].
type Config struct {
	AMQPURL    string
	Queue      string
	GatewayURL *url.URL
	Slots      int
	ScratchDir string
	Drain      time.Duration
	HTTPAddr   string

	// VirtualMachine is the operator's word that this worker has a virtual machine to itself.
	VirtualMachine       bool
	AllowSingleIsolation bool

	ScanEnabled bool
	ClamdSocket string
	// ScanMaxBytes must not be above StreamMaxLength and MaxFileSize in clamd.conf.
	ScanMaxBytes int64
	// YaraRulesDir holds the operator's own rules. Empty means only the built-in ones.
	YaraRulesDir string

	// The three TLS files are all set or all empty.
	TLSCertFile string
	TLSKeyFile  string
	TLSCAFile   string
}

// Queues are the names that QUEUE may hold.
var Queues = []string{
	"convert.image",
	"convert.document",
	"convert.media",
	"convert.media-large",
	"convert.ebook",
	"convert.data",
}

// Load reads and checks the environment. The error names every wrong variable, and never its
// value, because AMQP_URL holds a password.
func Load(getenv func(string) string) (Config, error) {
	env := reader{getenv: getenv}
	config := Config{
		AMQPURL:              env.required("AMQP_URL"),
		Queue:                env.oneOf("QUEUE", "", Queues...),
		Slots:                int(env.integer("SLOTS", 1, 1, 256)),
		ScratchDir:           env.text("SCRATCH_DIR", "/scratch"),
		Drain:                time.Duration(env.integer("DRAIN_SECONDS", 300, 0, 86_400)) * time.Second,
		HTTPAddr:             env.text("HTTP_ADDR", ":9100"),
		VirtualMachine:       env.oneOf("SECOND_WALL", "gvisor", "gvisor", "vm") == "vm",
		AllowSingleIsolation: env.boolean("ALLOW_SINGLE_ISOLATION"),
		ScanEnabled:          env.oneOf("SCAN", "clamd", "clamd", "off") == "clamd",
		ClamdSocket:          env.text("CLAMD_SOCKET", "/run/clamav/clamd.sock"),
		ScanMaxBytes:         env.integer("SCAN_MAX_BYTES", 2000<<20, 1, 2000<<20),
		YaraRulesDir:         getenv("YARA_RULES_DIR"),
		TLSCertFile:          getenv("TLS_CERT_FILE"),
		TLSKeyFile:           getenv("TLS_KEY_FILE"),
		TLSCAFile:            getenv("TLS_CA_FILE"),
	}

	config.GatewayURL = env.httpURL("GATEWAY_URL")
	if config.AMQPURL != "" {
		if parsed, err := url.Parse(config.AMQPURL); err != nil || (parsed.Scheme != "amqp" && parsed.Scheme != "amqps") {
			env.fail("AMQP_URL must be an amqp:// or amqps:// address")
		}
	}
	tlsFiles := []string{config.TLSCertFile, config.TLSKeyFile, config.TLSCAFile}
	if slices.Contains(tlsFiles, "") && slices.ContainsFunc(tlsFiles, func(name string) bool { return name != "" }) {
		env.fail("TLS_CERT_FILE, TLS_KEY_FILE and TLS_CA_FILE go together")
	}
	for _, name := range tlsFiles {
		if _, err := os.Stat(name); name != "" && err != nil {
			env.fail("a TLS file cannot be read: " + name)
		}
	}
	if config.TLSCertFile != "" && config.GatewayURL != nil && config.GatewayURL.Scheme != "https" {
		env.fail("GATEWAY_URL must be https:// when the TLS files are set")
	}

	return config, errors.Join(env.problems...)
}

type reader struct {
	getenv   func(string) string
	problems []error
}

func (r *reader) fail(problem string) {
	r.problems = append(r.problems, errors.New(problem))
}

func (r *reader) text(name, fallback string) string {
	if value := r.getenv(name); value != "" {
		return value
	}
	return fallback
}

func (r *reader) required(name string) string {
	value := r.getenv(name)
	if value == "" {
		r.fail(name + " is required")
	}
	return value
}

func (r *reader) oneOf(name, fallback string, allowed ...string) string {
	value := r.text(name, fallback)
	if !slices.Contains(allowed, value) {
		r.fail(fmt.Sprintf("%s must be one of %v", name, allowed))
	}
	return value
}

func (r *reader) boolean(name string) bool {
	return r.oneOf(name, "false", "true", "false") == "true"
}

func (r *reader) integer(name string, fallback, low, high int64) int64 {
	value, err := strconv.ParseInt(r.text(name, strconv.FormatInt(fallback, 10)), 10, 64)
	if err != nil || value < low || value > high {
		r.fail(fmt.Sprintf("%s must be a whole number from %d to %d", name, low, high))
	}
	return value
}

func (r *reader) httpURL(name string) *url.URL {
	value := r.required(name)
	if value == "" {
		return nil
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		r.fail(name + " must be an http:// or https:// address")
		return nil
	}
	return parsed
}
