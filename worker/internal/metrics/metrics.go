// Package metrics counts what the worker does and prints it in the Prometheus text format.
package metrics

import (
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// Metrics is safe for concurrent use. The zero value is ready.
type Metrics struct {
	Running   atomic.Int64
	Consuming atomic.Bool

	cpuMillis     atomic.Int64
	downloadBytes atomic.Int64
	uploadBytes   atomic.Int64

	mu       sync.Mutex
	finished map[outcome]int64
	stages   map[string]stage
}

// The labels come from fixed lists in this program, so they need no escaping.
type outcome struct{ outcome, code string }

type stage struct {
	seconds float64
	count   int64
}

// Finished counts one task. The outcome is "completed", "failed", "invalid", "infected",
// "lost", "requeued" or "rejected".
func (m *Metrics) Finished(result, errorCode string, cpuMillis int64) {
	m.cpuMillis.Add(cpuMillis)

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.finished == nil {
		m.finished = map[outcome]int64{}
	}
	m.finished[outcome{result, errorCode}]++
}

// Stage adds the time since start to one of "download", "scan", "convert" and "upload".
func (m *Metrics) Stage(name string, start time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.stages == nil {
		m.stages = map[string]stage{}
	}
	current := m.stages[name]
	m.stages[name] = stage{current.seconds + time.Since(start).Seconds(), current.count + 1}
}

// Downloaded and Uploaded count file bytes.
func (m *Metrics) Downloaded(bytes int64) { m.downloadBytes.Add(bytes) }
func (m *Metrics) Uploaded(bytes int64)   { m.uploadBytes.Add(bytes) }

func (m *Metrics) write(w io.Writer) {
	consuming := 0
	if m.Consuming.Load() {
		consuming = 1
	}
	fmt.Fprintf(w, "# TYPE paperwasp_worker_consuming gauge\npaperwasp_worker_consuming %d\n", consuming)
	fmt.Fprintf(w, "# TYPE paperwasp_worker_tasks_running gauge\npaperwasp_worker_tasks_running %d\n", m.Running.Load())
	fmt.Fprintf(w, "# TYPE paperwasp_worker_cpu_seconds_total counter\npaperwasp_worker_cpu_seconds_total %g\n", float64(m.cpuMillis.Load())/1000)
	fmt.Fprintf(w, "# TYPE paperwasp_worker_download_bytes_total counter\npaperwasp_worker_download_bytes_total %d\n", m.downloadBytes.Load())
	fmt.Fprintf(w, "# TYPE paperwasp_worker_upload_bytes_total counter\npaperwasp_worker_upload_bytes_total %d\n", m.uploadBytes.Load())

	m.mu.Lock()
	defer m.mu.Unlock()
	fmt.Fprint(w, "# TYPE paperwasp_worker_tasks_total counter\n")
	for key, count := range m.finished {
		fmt.Fprintf(w, "paperwasp_worker_tasks_total{outcome=%q,error_code=%q} %d\n", key.outcome, key.code, count)
	}
	fmt.Fprint(w, "# TYPE paperwasp_worker_stage_seconds summary\n")
	for _, name := range slices.Sorted(maps.Keys(m.stages)) {
		fmt.Fprintf(w, "paperwasp_worker_stage_seconds_sum{stage=%q} %g\n", name, m.stages[name].seconds)
		fmt.Fprintf(w, "paperwasp_worker_stage_seconds_count{stage=%q} %d\n", name, m.stages[name].count)
	}
}

// Handler serves /healthz, /readyz and /metrics.
func (m *Metrics) Handler() http.Handler {
	mux := http.NewServeMux()

	// GET /healthz: the process answers. Not tied to RabbitMQ, because a restart during its
	// outage would throw away running conversions.
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintln(w, "ok")
	})

	// GET /readyz: 503 while no messages can arrive.
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, _ *http.Request) {
		if !m.Consuming.Load() {
			http.Error(w, "not consuming", http.StatusServiceUnavailable)
			return
		}
		fmt.Fprintln(w, "ok")
	})

	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		m.write(w)
	})
	return mux
}
