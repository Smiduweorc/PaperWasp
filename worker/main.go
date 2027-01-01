// Paperwasp-worker converts files for PaperWasp. Without arguments it takes tasks from
// RabbitMQ. It starts itself again inside the sandbox as "convert" and "probe".
package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"paperwasp/worker/internal/config"
	"paperwasp/worker/internal/convert"
	"paperwasp/worker/internal/gateway"
	"paperwasp/worker/internal/metrics"
	"paperwasp/worker/internal/queue"
	"paperwasp/worker/internal/sandbox"
	"paperwasp/worker/internal/scan"
	"paperwasp/worker/internal/storage"
	"paperwasp/worker/internal/task"
	"paperwasp/worker/internal/yara"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "convert" {
		os.Exit(convert.Main(os.Stdin))
	}
	if len(os.Args) == 2 && os.Args[1] == "probe" {
		if err := convert.Probe(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 {
		fmt.Fprintln(os.Stderr, "usage: paperwasp-worker, configured by environment variables")
		os.Exit(2)
	}

	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := supervise(log); err != nil {
		log.Error("cannot start", "error", err)
		os.Exit(1)
	}
}

func supervise(log *slog.Logger) error {
	settings, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	if err := sandbox.AdoptOrphans(); err != nil {
		return fmt.Errorf("adopt orphans: %w", err)
	}
	wall, err := sandbox.Check(ctx, settings.VirtualMachine, settings.AllowSingleIsolation)
	if err != nil {
		return err
	}
	if wall == "none" {
		log.Warn("running with bubblewrap only, because ALLOW_SINGLE_ISOLATION is set")
	}
	trust, err := loadTLS(settings)
	if err != nil {
		return err
	}
	scanner, err := newScanner(ctx, settings, log)
	if err != nil {
		return err
	}

	rules, err := yara.Compile(ctx, settings.ScratchDir, settings.YaraRulesDir)
	if err != nil {
		return err
	}

	counters := &metrics.Metrics{}
	runner := &task.Runner{
		Searcher:   rules,
		SearchAll:  rules.Own,
		Gateway:    &gateway.Client{Base: settings.GatewayURL, HTTP: newHTTPClient(trust)},
		Storage:    &storage.Client{HTTP: newHTTPClient(storageTLS()), RetryPause: time.Second},
		Scanner:    scanner,
		ScratchDir: settings.ScratchDir,
		WorkerID:   workerID(),
		Slots:      settings.Slots,
		Metrics:    counters,
		Log:        log,
		Convert:    sandbox.Convert,
	}
	lock, err := runner.PrepareScratch()
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := serveMetrics(settings.HTTPAddr, counters, log); err != nil {
		return err
	}

	log.Info("started", "queue", settings.Queue, "secondWall", wall, "scanning", settings.ScanEnabled, "workerId", runner.WorkerID)
	consumer := &queue.Consumer{
		URL:     settings.AMQPURL,
		Queue:   settings.Queue,
		TLS:     trust,
		Slots:   settings.Slots,
		Drain:   settings.Drain,
		Handle:  runner.Run,
		Metrics: counters,
		Log:     log,
	}
	consumer.Run(ctx)
	log.Info("stopped")
	return nil
}

// newScanner waits for clamd, which needs up to a minute to load its signatures.
func newScanner(ctx context.Context, settings config.Config, log *slog.Logger) (task.Scanner, error) {
	if !settings.ScanEnabled {
		log.Warn("malware scanning is off, because SCAN=off")
		return nil, nil
	}
	clamd := &scan.Clamd{Socket: settings.ClamdSocket, MaxBytes: settings.ScanMaxBytes}
	const tries, pause = 60, 3 * time.Second
	var err error
	for range tries {
		if err = clamd.Check(ctx); err == nil {
			return clamd, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(pause):
		}
	}
	return nil, err
}

// loadTLS returns nil when no certificates are configured. The key pair is read again for
// every connection, because certificates are renewed while the worker runs.
func loadTLS(settings config.Config) (*tls.Config, error) {
	if settings.TLSCertFile == "" {
		return nil, nil
	}
	authorities, err := os.ReadFile(settings.TLSCAFile)
	if err != nil {
		return nil, fmt.Errorf("TLS_CA_FILE: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(authorities) {
		return nil, errors.New("TLS_CA_FILE holds no certificate")
	}
	loadPair := func() (*tls.Certificate, error) {
		pair, err := tls.LoadX509KeyPair(settings.TLSCertFile, settings.TLSKeyFile)
		return &pair, err
	}
	if _, err := loadPair(); err != nil {
		return nil, fmt.Errorf("TLS_CERT_FILE and TLS_KEY_FILE: %w", err)
	}
	return &tls.Config{
		MinVersion: tls.VersionTLS13,
		RootCAs:    pool,
		GetClientCertificate: func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
			return loadPair()
		},
	}, nil
}

// storageTLS trusts the system's authorities, or SSL_CERT_FILE. The worker's certificate is
// for the gateway and is not shown to the file storage.
func storageTLS() *tls.Config {
	return &tls.Config{MinVersion: tls.VersionTLS12}
}

// newHTTPClient follows no redirect and no proxy variable: a signed address must reach the
// host it names and no other.
func newHTTPClient(trust *tls.Config) *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			TLSClientConfig:       trust,
			DialContext:           (&net.Dialer{Timeout: 5 * time.Second}).DialContext,
			TLSHandshakeTimeout:   5 * time.Second,
			ResponseHeaderTimeout: time.Minute,
			IdleConnTimeout:       time.Minute,
			MaxIdleConnsPerHost:   8,
			ForceAttemptHTTP2:     true,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func serveMetrics(address string, counters *metrics.Metrics, log *slog.Logger) error {
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return fmt.Errorf("HTTP_ADDR: %w", err)
	}
	server := &http.Server{
		Handler:           counters.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      10 * time.Second,
		MaxHeaderBytes:    8 << 10,
	}
	go func() {
		// It runs until the process ends.
		log.Error("metrics server stopped", "error", server.Serve(listener))
	}()
	return nil
}

func workerID() string {
	name, err := os.Hostname()
	if err != nil {
		name = "worker"
	}
	suffix := make([]byte, 4)
	rand.Read(suffix)
	return fmt.Sprintf("%.40s-%s", name, hex.EncodeToString(suffix))
}
