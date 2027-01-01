//go:build e2e

package e2e

import (
	"net/http"
	"os"
	"sync/atomic"
	"testing"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"

	"paperwasp/worker/internal/fake"
	"paperwasp/worker/internal/gateway"
)

// TestWholeProgram plays gateway, storage and Dispatcher for a real worker container with
// QUEUE=convert.image. It needs AMQP_URL and FAKE_URL, where that worker reaches port 9000.
func TestWholeProgram(t *testing.T) {
	address := os.Getenv("FAKE_URL")
	if address == "" {
		t.Skip("FAKE_URL is not set")
	}
	connection, err := amqp.Dial(os.Getenv("AMQP_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	channel, err := connection.Channel()
	if err != nil {
		t.Fatal(err)
	}
	const queue = "convert.image"
	arguments := amqp.Table{"x-queue-type": "quorum", "x-delivery-limit": 3, "x-dead-letter-exchange": "convert.dead"}
	if _, err := channel.QueueDeclare(queue, true, false, false, false, arguments); err != nil {
		t.Fatal(err)
	}
	var current atomic.Pointer[fake.Server]
	go http.ListenAndServe(":9000", http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		current.Load().ServeHTTP(w, request)
	}))

	png := fixture(t, "png.png")
	eicar := []byte(`X5O!P%@AP[4\PZX54(P^)7CC)7}$` + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*")
	cases := []struct {
		name, outcome, errorCode string
		input                    []byte
	}{
		{"picture", "completed", "", png},
		{"EICAR", "infected", "infected", eicar},
		{"text named png", "invalid", "invalid_input", []byte("text")},
		// Over the SCAN_MAX_BYTES=1000000 this worker is started with.
		{"over the scan limit", "failed", "scan_failed", make([]byte, 1_000_001)},
	}
	for _, c := range cases {
		server := fake.New(t, c.input, "png", "webp")
		server.Task.Scan = gateway.Scan{Enabled: true, Patterns: "large"}
		server.URL = address
		current.Store(server)
		err := channel.PublishWithContext(t.Context(), "", queue, false, false, amqp.Publishing{
			DeliveryMode: amqp.Persistent, Body: []byte(`{"taskId":"` + "0199-e2e" + `","attempt":1,"token":"` + fake.Token + `"}`),
		})
		if err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		for server.Report(t) == nil && time.Since(start) < time.Minute {
			time.Sleep(20 * time.Millisecond)
		}
		report := server.Report(t)
		if report == nil {
			t.Fatal(c.name, "was not reported")
		}
		code := ""
		if report.ErrorCode != nil {
			code = *report.ErrorCode
		}
		if report.Outcome != c.outcome || code != c.errorCode {
			t.Errorf("%s: got %q %q, want %q %q", c.name, report.Outcome, code, c.outcome, c.errorCode)
		}
		t.Logf("%s: %s after %d ms", c.name, report.Outcome, time.Since(start).Milliseconds())
	}
}
