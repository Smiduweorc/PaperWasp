// Package fake is a Worker gateway and file storage for tests.
package fake

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"paperwasp/worker/internal/gateway"
)

// Secret values, so that a test can look for them in the logs.
const (
	Token     = "token-SECRET"
	Lease     = "lease-SECRET"
	Signature = "signature-SECRET"
)

// Server holds one task at a time. Set the fields before the first call; change them later
// only with [Server.Change].
type Server struct {
	URL string

	mu        sync.Mutex
	Input     []byte
	Task      gateway.Task
	PartBytes int64
	Cancel    bool
	// Status answers a call ("claim", "heartbeat", "output", "finish", "download",
	// "upload") with this code instead, as many times as FailTimes says; -1 is always.
	Status    map[string]int
	FailTimes map[string]int

	calls    map[string]int
	uploaded map[int][]byte
	progress []int
	report   *gateway.Report
	problems []string
}

// New starts a server that hands out input as the given conversion.
func New(t testing.TB, input []byte, from, target string) *Server {
	server := &Server{
		Input:     input,
		PartBytes: 5 << 20,
		Task: gateway.Task{
			Lease:            Lease,
			HeartbeatSeconds: 1,
			Input:            gateway.Input{Format: from},
			Target:           target,
			ResultFormat:     target,
			Limits:           gateway.Limits{Seconds: 300, MemoryBytes: 2 << 30, OutputBytes: 1 << 30},
		},
		Status:    map[string]int{},
		FailTimes: map[string]int{},
		calls:     map[string]int{},
		uploaded:  map[int][]byte{},
	}
	listener := httptest.NewServer(server)
	t.Cleanup(listener.Close)
	server.URL = listener.URL
	return server
}

// Change runs edit while no request is being answered.
func (s *Server) Change(edit func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	edit()
}

// Calls returns how often a call arrived.
func (s *Server) Calls(name string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.calls[name]
}

// Report returns the body of finish, or nil. It fails the test if a call broke the contract.
func (s *Server) Report(t testing.TB) *gateway.Report {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, problem := range s.problems {
		t.Error("contract:", problem)
	}
	return s.report
}

// Result joins the uploaded parts.
func (s *Server) Result() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	var all []byte
	for number := 1; number <= len(s.uploaded); number++ {
		all = append(all, s.uploaded[number]...)
	}
	return all
}

// Progress returns the numbers from the heartbeats.
func (s *Server) Progress() []int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]int(nil), s.progress...)
}

// ServeHTTP lets a test put the server behind an address of its own.
func (s *Server) ServeHTTP(w http.ResponseWriter, request *http.Request) {
	body, _ := io.ReadAll(request.Body)
	s.mu.Lock()
	defer s.mu.Unlock()

	path := strings.Split(strings.Trim(request.URL.Path, "/"), "/")
	name := path[len(path)-1]
	if path[0] == "storage" {
		name = path[1]
	}
	s.calls[name]++
	if status := s.Status[name]; status != 0 && s.FailTimes[name] != 0 {
		s.FailTimes[name]--
		w.WriteHeader(status)
		return
	}

	switch {
	case path[0] == "storage":
		s.storage(w, request, path, body)
	case request.Method != http.MethodPost || request.Header.Get("Authorization") != "Bearer "+Token:
		s.problems = append(s.problems, "wrong method or token for "+name)
		w.WriteHeader(http.StatusUnauthorized)
	default:
		s.gateway(w, name, body)
	}
}

func (s *Server) storage(w http.ResponseWriter, request *http.Request, path []string, body []byte) {
	if request.URL.Query().Get("X-Signature") != Signature || request.Header.Get("Authorization") != "" {
		s.problems = append(s.problems, "storage: bad signature, or the token was sent along")
	}
	if path[1] == "download" {
		w.Write(s.Input)
		return
	}
	var number int
	fmt.Sscan(path[2], &number)
	s.uploaded[number] = body
	w.Header().Set("ETag", fmt.Sprintf("%q", fmt.Sprintf("etag-%d", number)))
}

func (s *Server) gateway(w http.ResponseWriter, name string, body []byte) {
	var fields struct {
		WorkerID string `json:"workerId"`
		Lease    string `json:"lease"`
		Progress int    `json:"progress"`
		Size     int64  `json:"size"`
	}
	if err := json.Unmarshal(body, &fields); err != nil {
		s.problems = append(s.problems, name+": "+err.Error())
	}
	if name != "claim" && fields.Lease != Lease {
		s.problems = append(s.problems, name+": wrong lease")
	}

	var answer any = struct{}{}
	switch name {
	case "claim":
		if fields.WorkerID == "" {
			s.problems = append(s.problems, "claim: no workerId")
		}
		claimed := s.Task
		claimed.Input.Size = int64(len(s.Input))
		claimed.Input.URL = s.URL + "/storage/download?X-Signature=" + Signature
		answer = claimed
	case "heartbeat":
		s.progress = append(s.progress, fields.Progress)
		answer = map[string]bool{"cancel": s.Cancel}
	case "output":
		type part struct {
			Number int    `json:"number"`
			URL    string `json:"url"`
		}
		parts := []part{}
		for number := 1; number == 1 || int64(number-1)*s.PartBytes < fields.Size; number++ {
			parts = append(parts, part{number, fmt.Sprintf("%s/storage/upload/%d?X-Signature=%s", s.URL, number, Signature)})
		}
		answer = map[string]any{"partBytes": s.PartBytes, "parts": parts}
	case "finish":
		s.report = &gateway.Report{}
		if err := json.Unmarshal(body, s.report); err != nil {
			s.problems = append(s.problems, "finish: "+err.Error())
		}
	default:
		w.WriteHeader(http.StatusNotFound)
		return
	}
	json.NewEncoder(w).Encode(answer)
}
