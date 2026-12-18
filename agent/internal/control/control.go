// Package control serves the agent's bounded local control protocol.
package control

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	SocketPath       = "/run/limpet/agent.sock"
	maxRequestBytes  = 8192
	maxConcurrent    = 32
	operationTimeout = 3 * time.Minute
	requestTimeout   = 3 * time.Second
)

// Response is the intentionally small, redacted status/config projection.
type Response struct {
	ServerURL       string `json:"server_url,omitempty"`
	Hint            string `json:"hint,omitempty"`
	State           string `json:"state,omitempty"`
	Version         string `json:"version,omitempty"`
	LastAttempt     string `json:"last_attempt,omitempty"`
	LastSuccess     string `json:"last_success,omitempty"`
	Error           string `json:"error,omitempty"`
	IntervalSeconds int    `json:"interval_seconds,omitempty"`
	Docker          bool   `json:"docker,omitempty"`
}

type request struct {
	ServerURL string `json:"server_url,omitempty"`
	Token     string `json:"token,omitempty"`
	Operation string `json:"operation"`
}

// Listen starts a local Unix socket server. Only status and config are available
// to non-root peers; all other operations require uid 0.
func Listen(path string, handle func(string, string, string) Response) (io.Closer, error) {
	if handle == nil {
		return nil, errors.New("control: nil handler")
	}

	parent := filepath.Dir(path)

	dir, err := os.Open(parent)
	if err != nil {
		return nil, fmt.Errorf("control: open socket directory: %w", err)
	}
	defer dir.Close()

	info, err := dir.Stat()
	if err != nil {
		return nil, fmt.Errorf("control: inspect socket directory: %w", err)
	}

	if !info.IsDir() || info.Mode().Perm()&0o002 != 0 {
		return nil, errors.New("control: socket directory must be a directory not writable by others")
	}

	// Serialize stale-socket cleanup and bind across simultaneous starts.
	if err := syscall.Flock(int(dir.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return nil, fmt.Errorf("control: lock socket directory: %w", err)
	}

	if st, err := os.Lstat(path); err == nil {
		if st.Mode()&os.ModeSocket == 0 {
			return nil, errors.New("control: refusing to replace non-socket path")
		}

		conn, probeErr := net.DialTimeout("unix", path, requestTimeout)
		if probeErr == nil {
			_ = conn.Close()
			return nil, errors.New("control: agent already running")
		}

		if !errors.Is(probeErr, syscall.ECONNREFUSED) {
			return nil, fmt.Errorf("control: probe existing socket: %w", probeErr)
		}

		if err := os.Remove(path); err != nil {
			return nil, fmt.Errorf("control: remove stale socket: %w", err)
		}
	} else if !os.IsNotExist(err) {
		return nil, fmt.Errorf("control: inspect socket: %w", err)
	}

	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, fmt.Errorf("control: listen: %w", err)
	}
	// All local users may inspect status. SO_PEERCRED gates mutations.
	if err := os.Chmod(path, 0o666); err != nil {
		ln.Close()

		return nil, fmt.Errorf("control: set socket permissions: %w", err)
	}

	s := &server{listener: ln, handle: handle, slots: make(chan struct{}, maxConcurrent), done: make(chan struct{})}
	go s.serve()

	return s, nil
}

// Call sends one operation to the local daemon and decodes its response.
func Call(path, op string) (Response, error) {
	return send(path, op, "", "")
}

func Enroll(path, token, serverURL string, force bool) (Response, error) {
	if force {
		return send(path, "reauth", token, serverURL)
	}

	return send(path, "enroll", token, serverURL)
}

func send(path, op, token, serverURL string) (Response, error) {
	var zero Response
	if !validOperation(op) {
		return zero, errors.New("control: unknown operation")
	}

	c, err := net.DialTimeout("unix", path, requestTimeout)
	if err != nil {
		return zero, err
	}
	defer c.Close()

	timeout := requestTimeout
	if op != "config" && op != "status" {
		timeout = operationTimeout
	}

	_ = c.SetDeadline(time.Now().Add(timeout))
	if err := json.NewEncoder(c).Encode(request{Operation: op, Token: token, ServerURL: serverURL}); err != nil {
		return zero, err
	}

	if uc, ok := c.(*net.UnixConn); ok {
		_ = uc.CloseWrite()
	}

	var result Response
	if err := json.NewDecoder(io.LimitReader(c, maxRequestBytes)).Decode(&result); err != nil {
		return zero, err
	}

	return result, nil
}

type server struct {
	listener  net.Listener
	handle    func(string, string, string) Response
	slots     chan struct{}
	done      chan struct{}
	closeOnce sync.Once
}

func (s *server) serve() {
	for {
		c, err := s.listener.Accept()
		if err != nil {
			select {
			case <-s.done:
				return
			default:
				continue
			}
		}

		select {
		case s.slots <- struct{}{}:
			go func() { defer func() { <-s.slots }(); s.serveConn(c) }()
		default:
			c.Close()
		}
	}
}

func (s *server) serveConn(c net.Conn) {
	defer c.Close()

	_ = c.SetDeadline(time.Now().Add(requestTimeout))

	uid, err := peerUID(c)
	if err != nil {
		return
	}

	raw, err := io.ReadAll(io.LimitReader(c, maxRequestBytes+1))
	if err != nil || len(raw) > maxRequestBytes {
		return
	}

	dec := json.NewDecoder(bytes.NewReader(raw))

	var req request
	if err := dec.Decode(&req); err != nil {
		return
	}

	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return
	}

	if !validOperation(req.Operation) {
		return
	}

	if !authorized(uid, req.Operation) {
		return
	}

	if uid == 0 {
		_ = c.SetWriteDeadline(time.Now().Add(operationTimeout))
	}

	enc := json.NewEncoder(c)
	_ = enc.Encode(s.handle(req.Operation, req.Token, req.ServerURL))
}

func (s *server) Close() error {
	var err error

	s.closeOnce.Do(func() { close(s.done); err = s.listener.Close() })

	return err
}

func validOperation(op string) bool {
	switch op {
	case "enroll", "status", "config", "logout", "logout-local", "reauth", "down", "up", "sync":
		return true
	}

	return false
}

func authorized(uid uint32, op string) bool {
	return validOperation(op) && (uid == 0 || op == "status" || op == "config")
}

// Tracker records only timestamps and a coarse failure category, never raw errors.
type Tracker struct {
	mu                                         sync.RWMutex
	state, lastAttempt, lastSuccess, lastError string
}

func (t *Tracker) Attempt() {
	t.mu.Lock()
	defer t.mu.Unlock()

	t.lastAttempt = time.Now().UTC().Format(time.RFC3339)
	if t.lastSuccess == "" {
		t.state = "awaiting first push"
	}
}

func (t *Tracker) Result(err error) {
	t.mu.Lock()
	defer t.mu.Unlock()

	if err == nil {
		t.lastSuccess = time.Now().UTC().Format(time.RFC3339)
		t.lastError = ""
		t.state = "reporting"

		return
	}

	t.lastError = failureCategory(err)
	t.state = "upload failed"
}

func (t *Tracker) Snapshot() Response {
	t.mu.RLock()
	defer t.mu.RUnlock()

	state := t.state
	if state == "" {
		state = "awaiting first push"
	}

	return Response{State: state, LastAttempt: t.lastAttempt, LastSuccess: t.lastSuccess, Error: t.lastError}
}

func failureCategory(err error) string {
	s := strings.ToLower(err.Error())
	switch {
	case strings.Contains(s, "timeout") || strings.Contains(s, "deadline exceeded"):
		return "timeout"
	case strings.Contains(s, "http") || strings.Contains(s, "status"):
		return "server rejected upload"
	case strings.Contains(s, "dial") || strings.Contains(s, "connect") || strings.Contains(s, "network"):
		return "network unavailable"
	default:
		return "upload failed"
	}
}

// Reset clears report history when the daemon changes identity.
func (t *Tracker) Reset() {
	t.mu.Lock()
	defer t.mu.Unlock()

	t.state, t.lastAttempt, t.lastSuccess, t.lastError = "", "", "", ""
}
