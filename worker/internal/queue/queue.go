// Package queue takes messages from RabbitMQ and settles each one when its task is done.
package queue

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"regexp"
	"sync"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"

	"paperwasp/worker/internal/gateway"
	"paperwasp/worker/internal/metrics"
	"paperwasp/worker/internal/task"
)

const (
	dialTimeout       = 10 * time.Second
	amqpHeartbeat     = 15 * time.Second
	reconnectFirst    = time.Second
	reconnectPauseMax = 30 * time.Second
	messageBytesMax   = 16 << 10

	// The broker takes a message back after 30 minutes by default. Long films need more, and
	// a stuck task is ended by its own limits long before this.
	consumerTimeout = 24 * time.Hour
)

// Consumer keeps SLOTS tasks running for as long as messages arrive.
type Consumer struct {
	URL   string
	Queue string
	// TLS applies to amqps:// addresses.
	TLS     *tls.Config
	Slots   int
	Drain   time.Duration
	Handle  func(context.Context, gateway.Message) task.Decision
	Metrics *metrics.Metrics
	Log     *slog.Logger
}

// Run consumes until ctx ends, reconnecting by itself. Then it waits up to Drain for the
// running tasks, stops the rest and returns.
func (c *Consumer) Run(ctx context.Context) {
	// Tasks outlive a lost connection, and slots are theirs, not the connection's.
	taskContext, stopTasks := context.WithCancelCause(context.Background())
	defer stopTasks(nil)
	slots := make(chan struct{}, c.Slots)
	var running sync.WaitGroup

	pause := reconnectFirst
	for ctx.Err() == nil {
		connectedAt := time.Now()
		err := c.consume(ctx, taskContext, stopTasks, slots, &running)
		c.Metrics.Consuming.Store(false)
		if ctx.Err() != nil {
			break
		}
		if time.Since(connectedAt) > time.Minute {
			pause = reconnectFirst
		}
		c.Log.Warn("not consuming, will reconnect", "error", err, "pauseSeconds", pause.Seconds())
		select {
		case <-ctx.Done():
		case <-time.After(pause/2 + rand.N(pause)):
		}
		pause = min(pause*2, reconnectPauseMax)
	}
	// Only tasks from an earlier, lost connection can still run here.
	c.drain(&running, stopTasks)
}

func (c *Consumer) consume(ctx, taskContext context.Context, stopTasks context.CancelCauseFunc, slots chan struct{}, running *sync.WaitGroup) error {
	connection, err := amqp.DialConfig(c.URL, amqp.Config{
		Heartbeat: amqpHeartbeat,
		// The library writes the server's name into it, and the gateway client has it too.
		TLSClientConfig: c.TLS.Clone(),
		Dial:            amqp.DefaultDial(dialTimeout),
		Properties:      amqp.Table{"connection_name": "paperwasp worker " + c.Queue},
	})
	if err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	defer connection.Close()
	channel, err := connection.Channel()
	if err != nil {
		return fmt.Errorf("open channel: %w", err)
	}
	if _, err := channel.QueueDeclarePassive(c.Queue, true, false, false, false, nil); err != nil {
		return fmt.Errorf("queue does not exist yet: %w", err)
	}
	if err := channel.Qos(c.Slots, 0, false); err != nil {
		return fmt.Errorf("prefetch: %w", err)
	}
	const consumerTag = "worker"
	deliveries, err := channel.Consume(c.Queue, consumerTag, false, false, false, false, amqp.Table{
		"x-consumer-timeout": consumerTimeout.Milliseconds(),
	})
	if err != nil {
		return fmt.Errorf("consume: %w", err)
	}
	c.Metrics.Consuming.Store(true)
	c.Log.Info("consuming", "queue", c.Queue, "slots", c.Slots)

	for {
		select {
		case <-ctx.Done():
			c.Metrics.Consuming.Store(false)
			c.Log.Info("stopping", "drainSeconds", c.Drain.Seconds())
			if err := channel.Cancel(consumerTag, false); err != nil {
				c.Log.Warn("cancel consumer", "error", err)
			}
			// Handed out but not started: any other worker can have these now.
			for delivery := range deliveries {
				c.settle(delivery, task.Requeue)
			}
			c.drain(running, stopTasks)
			return nil
		case delivery, open := <-deliveries:
			if !open {
				return errors.New("the broker closed the consumer")
			}
			running.Go(func() { c.process(ctx, taskContext, delivery, slots) })
		}
	}
}

func (c *Consumer) process(ctx, taskContext context.Context, delivery amqp.Delivery, slots chan struct{}) {
	message, err := parse(delivery.Body)
	if err != nil {
		c.Log.Error("unreadable message", "error", err)
		c.settle(delivery, task.Reject)
		return
	}

	// After a reconnect the old tasks still hold their slots.
	select {
	case slots <- struct{}{}:
	case <-ctx.Done():
		c.settle(delivery, task.Requeue)
		return
	}
	defer func() { <-slots }()
	c.settle(delivery, c.Handle(taskContext, message))
}

// drain waits for running tasks, and cancels them when the time is up. They stop within
// seconds then, because nothing after a cancel waits for a network answer.
func (c *Consumer) drain(running *sync.WaitGroup, stopTasks context.CancelCauseFunc) {
	timer := time.AfterFunc(c.Drain, func() {
		c.Log.Warn("drain time is up, returning tasks to the queue")
		stopTasks(task.ErrDraining)
	})
	defer timer.Stop()
	running.Wait()
}

// settle can fail when the connection is gone. The broker has then already returned the
// message, and claiming it again answers 409 or voids the old lease.
func (c *Consumer) settle(delivery amqp.Delivery, decision task.Decision) {
	var err error
	switch decision {
	case task.Acknowledge:
		err = delivery.Ack(false)
	case task.Requeue:
		err = delivery.Nack(false, true)
	case task.Reject:
		err = delivery.Nack(false, false)
	default:
		panic(fmt.Sprintf("unknown decision %d", decision))
	}
	if err != nil {
		c.Log.Warn("message not settled", "error", err)
	}
}

// The ID becomes part of an address.
var taskID = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

func parse(body []byte) (gateway.Message, error) {
	var message gateway.Message
	if len(body) > messageBytesMax {
		return message, fmt.Errorf("%d bytes long", len(body))
	}
	// The decoder's own error could quote the token.
	if err := json.Unmarshal(body, &message); err != nil {
		return message, errors.New("not the expected JSON")
	}
	if !taskID.MatchString(message.TaskID) || message.Attempt < 1 || message.Token == "" {
		return message, errors.New("taskId, attempt or token is missing or malformed")
	}
	return message, nil
}
