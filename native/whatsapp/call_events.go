package main

// The call events of PROTOCOL.md, and the line they leave through: one queue and one writer, so a
// core that is slow to read stdout never holds the sound, and the events of a call keep their order.

import (
	"encoding/json"
	"sync"
	"time"
)

type callRingingEvent struct {
	Event string `json:"event"` // "call_ringing"
	Call  string `json:"call"`
	Chat  string `json:"chat"`
	Phone string `json:"phone,omitempty"`
	At    int64  `json:"at"`
}

type callBusyEvent struct {
	Event string `json:"event"` // "call_busy"
	Call  string `json:"call"`
	Chat  string `json:"chat"`
	Phone string `json:"phone,omitempty"`
	At    int64  `json:"at"`
}

type callPlacedEvent struct {
	Event string `json:"event"` // "call_placed"
	Ref   string `json:"ref"`
	Call  string `json:"call"`
}

type callAcceptedEvent struct {
	Event string `json:"event"` // "call_accepted"
	Call  string `json:"call"`
}

type callSkippedEvent struct {
	Event  string `json:"event"` // "call_skipped"
	Reason string `json:"reason"`
}

type callStartedEvent struct {
	Event        string `json:"event"` // "call_started"
	Call         string `json:"call"`
	Conversation string `json:"conversation,omitempty"`
}

type callTurnEvent struct {
	Event string `json:"event"` // "call_turn"
	Call  string `json:"call"`
	Who   string `json:"who"`
	Text  string `json:"text"`
	Fix   bool   `json:"fix,omitempty"`
}

type callToolEvent struct {
	Event string          `json:"event"` // "call_tool"
	Call  string          `json:"call"`
	Tool  string          `json:"tool"`
	Name  string          `json:"name"`
	Args  json.RawMessage `json:"args"`
}

type callEndedEvent struct {
	Event   string      `json:"event"` // "call_ended"
	Call    string      `json:"call"`
	Reason  string      `json:"reason"`
	Seconds int64       `json:"seconds"`
	Detail  string      `json:"detail,omitempty"`
	Metrics callMetrics `json:"metrics"`
}

type callMetrics struct {
	Frames       int   `json:"frames"`
	FirstFrameMs int64 `json:"firstFrameMs"` // since answering; -1: none
	LastFrameMs  int64 `json:"lastFrameMs"`
	LongestGapMs int64 `json:"longestGapMs"`
	Gaps         int   `json:"gaps"` // over 200 ms
	LateMaxMs    int64 `json:"lateMaxMs"`
	Pauses       int   `json:"pauses"`       // times the voice went quiet for the person
	PausesKept   int   `json:"pausesKept"`   // of those, the ones that were speech
	OverDb       int   `json:"overDb"`       // the loudest the person was while the voice spoke
	VoiceReadyMs int64 `json:"voiceReadyMs"` // -1: the voice service was never ready
}

type callsStatusEvent struct {
	Event        string `json:"event"` // "calls_status"
	Calls        bool   `json:"calls"`
	CallsProblem string `json:"callsProblem,omitempty"`
}

type eventQueue struct {
	emit func(any)

	mu    sync.Mutex
	items []any
	wake  chan struct{}
}

func newEventQueue(emit func(any)) *eventQueue {
	q := &eventQueue{emit: emit, wake: make(chan struct{}, 1)}
	go q.run()
	return q
}

// put never blocks.
func (q *eventQueue) put(v any) {
	q.mu.Lock()
	q.items = append(q.items, v)
	q.mu.Unlock()
	select {
	case q.wake <- struct{}{}:
	default:
	}
}

func (q *eventQueue) run() {
	for range q.wake {
		for {
			q.mu.Lock()
			if len(q.items) == 0 {
				q.mu.Unlock()
				break
			}
			v := q.items[0]
			q.items = q.items[1:]
			q.mu.Unlock()
			if done, ok := v.(chan struct{}); ok {
				close(done)
				continue
			}
			q.emit(v)
		}
	}
}

// flush waits, briefly, until everything put so far has been written.
func (q *eventQueue) flush(wait time.Duration) {
	done := make(chan struct{})
	q.put(done)
	select {
	case <-done:
	case <-time.After(wait):
	}
}
