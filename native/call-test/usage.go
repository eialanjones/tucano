package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// dayUsage counts today's call time in DIR/usage.json, so a restart does not reset the limit.
type dayUsage struct {
	path  string
	limit time.Duration

	mu    sync.Mutex
	state usageState
}

type usageState struct {
	Day     string  `json:"day"`
	Seconds float64 `json:"seconds"`
}

func loadUsage(dir string, limit time.Duration) (*dayUsage, error) {
	u := &dayUsage{path: filepath.Join(dir, "usage.json"), limit: limit}
	data, err := os.ReadFile(u.path)
	if errors.Is(err, fs.ErrNotExist) {
		return u, nil
	}
	if err != nil {
		return nil, err
	}
	// A damaged file is an error: starting from zero would silently lift the limit.
	return u, json.Unmarshal(data, &u.state)
}

// today resets the count when the date changed. u.mu must be held.
func (u *dayUsage) today() {
	if day := time.Now().Format(time.DateOnly); u.state.Day != day {
		u.state = usageState{Day: day}
	}
}

func (u *dayUsage) remaining() time.Duration {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.today()
	return max(0, u.limit-time.Duration(u.state.Seconds*float64(time.Second)))
}

func (u *dayUsage) add(d time.Duration) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.today()
	u.state.Seconds += max(0, d).Seconds()
	if err := writeJSON(u.path, u.state); err != nil {
		appLog.Error().Err(err).Msg("Não consegui salvar a contagem de minutos.")
	}
}

// writeJSON replaces a file atomically.
func writeJSON(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
