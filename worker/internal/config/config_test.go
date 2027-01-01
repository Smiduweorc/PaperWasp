package config

import (
	"strings"
	"testing"
	"time"
)

func load(changes map[string]string) (Config, error) {
	values := map[string]string{
		"AMQP_URL":    "amqp://worker:SECRET@rabbitmq",
		"QUEUE":       "convert.image",
		"GATEWAY_URL": "https://gateway:9000",
	}
	for name, value := range changes {
		values[name] = value
	}
	return Load(func(name string) string { return values[name] })
}

func TestDefaults(t *testing.T) {
	config, err := load(nil)
	if err != nil {
		t.Fatal(err)
	}
	if config.Slots != 1 || config.Drain != 5*time.Minute || config.ScratchDir != "/scratch" {
		t.Errorf("%+v", config)
	}
	if !config.ScanEnabled || config.AllowSingleIsolation || config.VirtualMachine {
		t.Errorf("a protection is off by default: %+v", config)
	}
}

func TestWrongSettings(t *testing.T) {
	cases := []struct{ name, value, problem string }{
		{"AMQP_URL", "", "AMQP_URL is required"},
		{"AMQP_URL", "http://worker:SECRET@rabbitmq", "AMQP_URL must be"},
		{"AMQP_URL", "amqp://worker:SECRET\x7f@rabbitmq", "AMQP_URL must be"},
		{"QUEUE", "convert.dead", "QUEUE must be one of"},
		{"GATEWAY_URL", "gateway:9000", "GATEWAY_URL must be"},
		{"SLOTS", "0", "SLOTS must be"},
		{"SLOTS", "many", "SLOTS must be"},
		{"DRAIN_SECONDS", "-1", "DRAIN_SECONDS must be"},
		// A typing mistake must not switch the scan off, or isolation.
		{"SCAN", "false", "SCAN must be one of"},
		{"ALLOW_SINGLE_ISOLATION", "yes", "ALLOW_SINGLE_ISOLATION must be one of"},
		{"SECOND_WALL", "none", "SECOND_WALL must be one of"},
		{"SCAN_MAX_BYTES", "9999999999", "SCAN_MAX_BYTES must be"},
		{"TLS_CERT_FILE", "/etc/hosts", "go together"},
	}
	for _, c := range cases {
		_, err := load(map[string]string{c.name: c.value})
		if err == nil || !strings.Contains(err.Error(), c.problem) {
			t.Errorf("%s=%q: got %v", c.name, c.value, err)
		}
		if err != nil && strings.Contains(err.Error(), "SECRET") {
			t.Errorf("%s: the error holds the password", c.name)
		}
	}
}
