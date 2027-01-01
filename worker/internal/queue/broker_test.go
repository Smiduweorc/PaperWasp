//go:build e2e

package queue

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/url"
	"os"
	"sync"
	"testing"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"

	"paperwasp/worker/internal/gateway"
	"paperwasp/worker/internal/metrics"
	"paperwasp/worker/internal/task"
)

// Needs a RabbitMQ of the version in production: AMQP_URL=amqp://... go test -tags e2e ./internal/queue

type broker struct {
	channel *amqp.Channel
	queue   string
	dead    string
}

func newBroker(t *testing.T) broker {
	address := os.Getenv("AMQP_URL")
	if address == "" {
		t.Skip("AMQP_URL is not set")
	}
	connection, err := amqp.Dial(address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { connection.Close() })
	channel, err := connection.Channel()
	if err != nil {
		t.Fatal(err)
	}
	b := broker{channel, "test." + t.Name(), "test.dead." + t.Name()}
	if err := channel.ExchangeDeclare(b.dead, "fanout", true, false, false, false, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := channel.QueueDeclare(b.dead, true, false, false, false, nil); err != nil {
		t.Fatal(err)
	}
	if err := channel.QueueBind(b.dead, "", b.dead, false, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := channel.QueueDeclare(b.queue, true, false, false, false, amqp.Table{
		"x-queue-type": "quorum", "x-delivery-limit": 3, "x-dead-letter-exchange": b.dead,
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		channel.QueueDelete(b.queue, false, false, false)
		channel.QueueDelete(b.dead, false, false, false)
		channel.ExchangeDelete(b.dead, false, false)
	})
	return b
}

func (b broker) publish(t *testing.T, id string) {
	t.Helper()
	err := b.channel.PublishWithContext(t.Context(), "", b.queue, false, false, amqp.Publishing{
		DeliveryMode: amqp.Persistent, Body: []byte(`{"taskId":"` + id + `","attempt":1,"token":"t"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
}

func (b broker) waitForCount(t *testing.T, queue string, want int) {
	t.Helper()
	got := -1
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		state, err := b.channel.QueueDeclarePassive(queue, true, false, false, false, nil)
		if err != nil {
			t.Fatal(err)
		}
		if got = state.Messages; got == want {
			return
		}
	}
	t.Errorf("%s holds %d messages, want %d", queue, got, want)
}

func consumer(address, queue string, slots int, drain time.Duration, handle func(context.Context, gateway.Message) task.Decision) *Consumer {
	return &Consumer{
		URL: address, Queue: queue, Slots: slots, Drain: drain, Handle: handle,
		Metrics: &metrics.Metrics{}, Log: slog.New(slog.DiscardHandler),
	}
}

func start(c *Consumer) (stop func()) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); c.Run(ctx) }()
	return func() { cancel(); <-done }
}

func receive(t *testing.T, from chan string, want string) string {
	t.Helper()
	select {
	case got := <-from:
		if want != "" && got != want {
			t.Errorf("got %q, want %q", got, want)
		}
		return got
	case <-time.After(15 * time.Second):
		t.Fatalf("%q did not arrive", want)
		return ""
	}
}

func TestDecisions(t *testing.T) {
	b := newBroker(t)
	seen := make(chan string, 10)
	var mu sync.Mutex
	returned := false
	stop := start(consumer(os.Getenv("AMQP_URL"), b.queue, 1, time.Second, func(_ context.Context, message gateway.Message) task.Decision {
		mu.Lock()
		defer mu.Unlock()
		seen <- message.TaskID
		if message.TaskID == "again" && !returned {
			returned = true
			return task.Requeue
		}
		if message.TaskID == "refused" {
			return task.Reject
		}
		return task.Acknowledge
	}))
	defer stop()

	b.publish(t, "done")
	receive(t, seen, "done")
	b.publish(t, "again")
	receive(t, seen, "again")
	receive(t, seen, "again")
	b.publish(t, "refused")
	receive(t, seen, "refused")
	b.publish(t, "../bad id")
	b.waitForCount(t, b.dead, 2)
	stop()
	b.waitForCount(t, b.queue, 0)
}

func TestSlotsAreNotExceeded(t *testing.T) {
	b := newBroker(t)
	started, release := make(chan string, 10), make(chan struct{})
	stop := start(consumer(os.Getenv("AMQP_URL"), b.queue, 2, time.Second, func(_ context.Context, message gateway.Message) task.Decision {
		started <- message.TaskID
		<-release
		return task.Acknowledge
	}))
	defer stop()
	for _, id := range []string{"1", "2", "3"} {
		b.publish(t, id)
	}
	receive(t, started, "")
	receive(t, started, "")
	select {
	case id := <-started:
		t.Error("a third task started:", id)
	case <-time.After(500 * time.Millisecond):
	}
	close(release)
	receive(t, started, "")
}

func TestDrain(t *testing.T) {
	b := newBroker(t)
	started := make(chan string, 10)
	stop := start(consumer(os.Getenv("AMQP_URL"), b.queue, 2, time.Second, func(ctx context.Context, message gateway.Message) task.Decision {
		started <- message.TaskID
		if message.TaskID == "short" {
			time.Sleep(300 * time.Millisecond)
			return task.Acknowledge
		}
		<-ctx.Done()
		return task.Requeue
	}))
	b.publish(t, "short")
	b.publish(t, "long")
	receive(t, started, "")
	receive(t, started, "")
	begin := time.Now()
	stop()
	if took := time.Since(begin); took < 900*time.Millisecond || took > 3*time.Second {
		t.Errorf("drained in %s, want about 1 s", took)
	}
	b.waitForCount(t, b.queue, 1)
}

func TestReconnects(t *testing.T) {
	b := newBroker(t)
	address, _ := url.Parse(os.Getenv("AMQP_URL"))
	proxy := newProxy(t, address.Host)
	address.Host = proxy.listener.Addr().String()

	seen := make(chan string, 10)
	c := consumer(address.String(), b.queue, 1, time.Second, func(_ context.Context, message gateway.Message) task.Decision {
		seen <- message.TaskID
		return task.Acknowledge
	})
	stop := start(c)
	defer stop()
	b.publish(t, "before")
	receive(t, seen, "before")
	proxy.cut()
	b.publish(t, "after")
	// "before" may come again, if the cut was faster than its acknowledgement.
	if got := receive(t, seen, ""); got == "before" {
		receive(t, seen, "after")
	} else if got != "after" {
		t.Errorf("got %q", got)
	}
}

type proxy struct {
	listener net.Listener
	target   string
	mu       sync.Mutex
	open     []net.Conn
}

func newProxy(t *testing.T, target string) *proxy {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	p := &proxy{listener: listener, target: target}
	go func() {
		for {
			client, err := listener.Accept()
			if err != nil {
				return
			}
			server, err := net.Dial("tcp", p.target)
			if err != nil {
				client.Close()
				continue
			}
			p.mu.Lock()
			p.open = append(p.open, client, server)
			p.mu.Unlock()
			go io.Copy(client, server)
			go io.Copy(server, client)
		}
	}()
	return p
}

func (p *proxy) cut() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, connection := range p.open {
		connection.Close()
	}
	p.open = nil
}
