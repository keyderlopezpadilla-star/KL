// neon — puente stdio ↔ NEON Studio.
//
// Los clientes MCP (Claude Desktop/Code, Codex, Gemini CLI, Cursor…) lanzan `neon mcp`.
// Este programa reenvía cada mensaje JSON-RPC del stdin al servidor MCP de la app
// (Streamable HTTP en 127.0.0.1, token Bearer) y escribe las respuestas en stdout.
//
//   - Lee puerto y token de <userData>/mcp_auth.json en cada (re)conexión: sin URLs ni tokens en la config del cliente.
//   - Si la app está cerrada, la arranca (launch.json) y espera a que el servidor responda.
//   - Si la app se reinicia, reinicializa la sesión de forma transparente.
//
// Solo biblioteca estándar.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const version = "0.3.0"

type auth struct {
	Port  int    `json:"port"`
	Token string `json:"token"`
}

type launch struct {
	Exe  string   `json:"exe"`
	Args []string `json:"args"`
}

type envelope struct {
	ID     json.RawMessage `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
}

func userDataDir() string {
	if d := os.Getenv("NEON_USERDATA"); d != "" {
		return d
	}
	// Copia instalada por la app: <userData>/cli/neon
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		if filepath.Base(dir) == "cli" {
			parent := filepath.Dir(dir)
			if _, err := os.Stat(filepath.Join(parent, "cli", "launch.json")); err == nil {
				return parent
			}
		}
	}
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "windows":
		if a := os.Getenv("APPDATA"); a != "" {
			return filepath.Join(a, "NEON Studio")
		}
		return filepath.Join(home, "AppData", "Roaming", "NEON Studio")
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", "NEON Studio")
	default:
		if x := os.Getenv("XDG_CONFIG_HOME"); x != "" {
			return filepath.Join(x, "NEON Studio")
		}
		return filepath.Join(home, ".config", "NEON Studio")
	}
}

func readAuth() (auth, error) {
	var a auth
	b, err := os.ReadFile(filepath.Join(userDataDir(), "mcp_auth.json"))
	if err != nil {
		return a, err
	}
	err = json.Unmarshal(b, &a)
	if a.Port == 0 || a.Token == "" {
		return a, errors.New("mcp_auth.json incompleto")
	}
	return a, err
}

type bridge struct {
	client   *http.Client
	out      *bufio.Writer
	outMu    sync.Mutex
	sessMu   sync.Mutex
	session  string
	initMsg  []byte
	protoVer string
	launched bool
	inflight sync.WaitGroup
}

func (b *bridge) write(msg []byte) {
	b.outMu.Lock()
	defer b.outMu.Unlock()
	b.out.Write(bytes.TrimRight(msg, "\r\n"))
	b.out.WriteByte('\n')
	b.out.Flush()
}

func (b *bridge) replyError(id json.RawMessage, code int, msg string) {
	if len(id) == 0 {
		return
	}
	resp, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": msg}})
	b.write(resp)
}

var errUnreachable = errors.New("NEON Studio no está abierto")

// post envía un mensaje y entrega las respuestas (JSON o SSE). Devuelve el estado HTTP.
func (b *bridge) post(body []byte, captureSession bool) (int, error) {
	a, err := readAuth()
	if err != nil {
		return 0, errUnreachable
	}
	req, _ := http.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:%d/mcp", a.Port), bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+a.Token)
	b.sessMu.Lock()
	if b.session != "" && !captureSession {
		req.Header.Set("Mcp-Session-Id", b.session)
	}
	if b.protoVer != "" {
		req.Header.Set("Mcp-Protocol-Version", b.protoVer)
	}
	b.sessMu.Unlock()
	resp, err := b.client.Do(req)
	if err != nil {
		return 0, errUnreachable
	}
	defer resp.Body.Close()
	if captureSession {
		if sid := resp.Header.Get("Mcp-Session-Id"); sid != "" {
			b.sessMu.Lock()
			b.session = sid
			b.sessMu.Unlock()
		}
	}
	if resp.StatusCode == 202 {
		return 202, nil
	}
	if resp.StatusCode == 404 || resp.StatusCode == 401 {
		io.Copy(io.Discard, resp.Body)
		return resp.StatusCode, nil
	}
	ct := resp.Header.Get("Content-Type")
	if strings.HasPrefix(ct, "text/event-stream") {
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 1<<20), 64<<20)
		var data []string
		for sc.Scan() {
			line := sc.Text()
			if strings.HasPrefix(line, "data:") {
				data = append(data, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
			} else if line == "" && len(data) > 0 {
				b.write([]byte(strings.Join(data, "\n")))
				data = nil
			}
		}
		if len(data) > 0 {
			b.write([]byte(strings.Join(data, "\n")))
		}
		return resp.StatusCode, nil
	}
	msg, _ := io.ReadAll(resp.Body)
	if len(bytes.TrimSpace(msg)) > 0 {
		b.write(msg)
	}
	return resp.StatusCode, nil
}

func (b *bridge) launchApp() {
	if b.launched || os.Getenv("NEON_NO_LAUNCH") != "" {
		return
	}
	b.launched = true
	raw, err := os.ReadFile(filepath.Join(userDataDir(), "cli", "launch.json"))
	if err != nil {
		return
	}
	var l launch
	if json.Unmarshal(raw, &l) != nil || l.Exe == "" {
		return
	}
	cmd := exec.Command(l.Exe, l.Args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, nil, nil
	_ = cmd.Start()
	go cmd.Wait()
}

func (b *bridge) healthy() bool {
	a, err := readAuth()
	if err != nil {
		return false
	}
	resp, err := b.client.Get(fmt.Sprintf("http://127.0.0.1:%d/health", a.Port))
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == 200
}

func (b *bridge) waitForApp(d time.Duration) bool {
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if b.healthy() {
			return true
		}
		time.Sleep(400 * time.Millisecond)
	}
	return false
}

// reinit rehace initialize + initialized tras un reinicio de la app (sin reenviar la respuesta al cliente).
func (b *bridge) reinit() bool {
	if b.initMsg == nil {
		return false
	}
	saved := b.out
	b.outMu.Lock()
	b.out = bufio.NewWriter(io.Discard)
	b.outMu.Unlock()
	st, err := b.post(b.initMsg, true)
	b.outMu.Lock()
	b.out = saved
	b.outMu.Unlock()
	if err != nil || st >= 400 {
		return false
	}
	b.post([]byte(`{"jsonrpc":"2.0","method":"notifications/initialized"}`), false)
	return true
}

func (b *bridge) handle(line []byte, env envelope) {
	isInit := env.Method == "initialize"
	if isInit {
		b.initMsg = append([]byte(nil), line...)
		var p struct {
			Params struct {
				ProtocolVersion string `json:"protocolVersion"`
			} `json:"params"`
		}
		if json.Unmarshal(line, &p) == nil {
			b.protoVer = p.Params.ProtocolVersion
		}
	}
	st, err := b.post(line, isInit)
	if err == errUnreachable {
		b.launchApp()
		if !b.waitForApp(45 * time.Second) {
			b.replyError(env.ID, -32000, "NEON Studio no está abierto. Ábrelo y vuelve a intentarlo.")
			return
		}
		if !isInit && !b.reinit() {
			b.replyError(env.ID, -32000, "No se pudo reconectar con NEON Studio")
			return
		}
		st, err = b.post(line, isInit)
	}
	if err == nil && st == 404 && !isInit {
		// La app se reinició: sesión nueva y reintento
		if b.reinit() {
			st, err = b.post(line, false)
		}
	}
	if err != nil {
		b.replyError(env.ID, -32000, err.Error())
	} else if st == 401 {
		b.replyError(env.ID, -32000, "Token rechazado: reabre NEON Studio para regenerar mcp_auth.json")
	} else if st >= 400 && st != 404 {
		b.replyError(env.ID, -32000, fmt.Sprintf("Error HTTP %d de NEON Studio", st))
	}
}

func (b *bridge) close() {
	b.inflight.Wait()
	a, err := readAuth()
	if err != nil || b.session == "" {
		return
	}
	req, _ := http.NewRequest("DELETE", fmt.Sprintf("http://127.0.0.1:%d/mcp", a.Port), nil)
	req.Header.Set("Authorization", "Bearer "+a.Token)
	req.Header.Set("Mcp-Session-Id", b.session)
	if resp, err := b.client.Do(req); err == nil {
		resp.Body.Close()
	}
}

func serve() {
	b := &bridge{client: &http.Client{Timeout: 10 * time.Minute}, out: bufio.NewWriterSize(os.Stdout, 1<<16)}
	in := bufio.NewReaderSize(os.Stdin, 1<<20)
	for {
		line, err := in.ReadBytes('\n')
		line = bytes.TrimSpace(line)
		if len(line) > 0 {
			var env envelope
			if json.Unmarshal(line, &env) != nil {
				b.write([]byte(`{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"JSON inválido"}}`))
			} else if env.Method == "initialize" || len(env.ID) == 0 {
				// initialize y notificaciones en orden; el resto en paralelo (un export largo no bloquea un ping)
				b.inflight.Wait()
				b.handle(line, env)
			} else {
				b.inflight.Add(1)
				go func(l []byte, e envelope) { defer b.inflight.Done(); b.handle(l, e) }(append([]byte(nil), line...), env)
			}
		}
		if err != nil {
			break
		}
	}
	b.close()
}

func main() {
	cmd := ""
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	switch cmd {
	case "mcp":
		serve()
	case "info":
		b := &bridge{client: &http.Client{Timeout: 3 * time.Second}}
		a, err := readAuth()
		if err != nil || !b.healthy() {
			fmt.Printf("NEON Studio: cerrado\nuserData: %s\n", userDataDir())
			os.Exit(3)
		}
		fmt.Printf("NEON Studio: abierto · http://127.0.0.1:%d/mcp\nuserData: %s\n", a.Port, userDataDir())
	case "print-config":
		exe, _ := os.Executable()
		cfg, _ := json.MarshalIndent(map[string]any{"mcpServers": map[string]any{"neon": map[string]any{"command": exe, "args": []string{"mcp"}}}}, "", "  ")
		fmt.Println(string(cfg))
	case "--version", "version":
		fmt.Println("neon", version)
	default:
		fmt.Println("neon " + version + " — puente MCP de NEON Studio\n\n  neon mcp            servidor MCP por stdio (para Claude, Codex, Gemini, Cursor…)\n  neon print-config   configuración JSON para el cliente\n  neon info           estado de la app\n  neon --version")
	}
}
