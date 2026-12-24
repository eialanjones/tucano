package main

// The socket to the voice service (ElevenLabs Agents) for one call. Its address is signed and what
// travels on it is what people say, so neither it, the errors that may quote it, nor a word of the
// talk is ever written to the logs.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	voiceFormat    = "pcm_16000"
	voiceReadMax   = 16 << 20 // one audio message can be far over the library's 32 KiB default
	voiceWriteWait = 5 * time.Second
	toolWait       = 15 * time.Second

	helpTool     = "pedir_ajuda"     // the core asks a person, and the talk goes on meanwhile
	helpToolWait = 120 * time.Second // it answers within 115 s
)

// voiceEvents is what the call hears from the socket. None of these may block.
type voiceEvents interface {
	voiceTurn(who, text string, fix bool)
	personSpoke()
	voiceTool(id, name string, args json.RawMessage)
	voiceClosed(normal bool) // the service or the network ended it (never after close)
	voicePanic(what string, r any)
}

type voiceBridge struct {
	conn         *websocket.Conn
	events       voiceEvents
	conversation string
	speech       *speechQueue
	mic          *micQueue

	ctx     context.Context
	cancel  context.CancelFunc
	closing atomic.Bool
	lateMax atomic.Int64 // ms the pacing timer fired late, at worst

	mu    sync.Mutex
	tools map[string]*time.Timer
}

type voiceMessage struct {
	Type     string `json:"type"`
	Metadata struct {
		ConversationID string `json:"conversation_id"`
		Out            string `json:"agent_output_audio_format"`
		In             string `json:"user_input_audio_format"`
	} `json:"conversation_initiation_metadata_event"`
	Audio struct {
		Base64  string `json:"audio_base_64"`
		EventID int64  `json:"event_id"`
	} `json:"audio_event"`
	Interruption struct {
		EventID int64 `json:"event_id"`
	} `json:"interruption_event"`
	Ping struct {
		EventID int64 `json:"event_id"`
	} `json:"ping_event"`
	User struct {
		Text string `json:"user_transcript"`
	} `json:"user_transcription_event"`
	Agent struct {
		Text string `json:"agent_response"`
	} `json:"agent_response_event"`
	Correction struct {
		Text string `json:"corrected_agent_response"`
	} `json:"agent_response_correction_event"`
	Tool struct {
		Name       string          `json:"tool_name"`
		ID         string          `json:"tool_call_id"`
		Parameters json.RawMessage `json:"parameters"`
	} `json:"client_tool_call"`
}

// dialVoice opens the socket, says init and waits for the service to be ready. ctx bounds only this;
// the bridge then lives until close.
func dialVoice(ctx context.Context, url string, init json.RawMessage, events voiceEvents) (*voiceBridge, error) {
	conn, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		return nil, errors.New("could not reach the voice service")
	}
	conn.SetReadLimit(voiceReadMax)
	v := &voiceBridge{conn: conn, events: events, speech: newSpeechQueue(), mic: &micQueue{}, tools: map[string]*time.Timer{}}
	v.ctx, v.cancel = context.WithCancel(context.Background())
	if err := conn.Write(ctx, websocket.MessageText, init); err != nil {
		v.close()
		return nil, errors.New("could not start the voice conversation")
	}
	for {
		m, err := v.read(ctx)
		if err != nil {
			v.close()
			return nil, errors.New("the voice service was not ready")
		}
		if m.Type != "conversation_initiation_metadata" {
			v.handle(m)
			continue
		}
		if m.Metadata.In != voiceFormat || m.Metadata.Out != voiceFormat {
			v.close()
			return nil, errors.New("the voice service must use " + voiceFormat + " both ways")
		}
		v.conversation = m.Metadata.ConversationID
		break
	}
	go v.listen()
	return v, nil
}

// read returns the next JSON message; one that isn't readable comes back empty.
func (v *voiceBridge) read(ctx context.Context) (voiceMessage, error) {
	var m voiceMessage
	_, data, err := v.conn.Read(ctx)
	if err != nil {
		return m, err
	}
	if json.Unmarshal(data, &m) != nil {
		return voiceMessage{}, nil
	}
	return m, nil
}

func (v *voiceBridge) guard(what string) {
	if r := recover(); r != nil {
		v.events.voicePanic(what, r)
	}
}

func (v *voiceBridge) listen() {
	defer v.guard("reading from the voice service")
	for {
		m, err := v.read(v.ctx)
		if err != nil {
			if !v.closing.Load() {
				status := websocket.CloseStatus(err)
				v.events.voiceClosed(status == websocket.StatusNormalClosure || status == websocket.StatusGoingAway)
			}
			return
		}
		v.handle(m)
	}
}

func (v *voiceBridge) handle(m voiceMessage) {
	switch m.Type {
	case "audio":
		if pcm, err := base64.StdEncoding.DecodeString(m.Audio.Base64); err == nil && len(pcm) > 0 {
			v.speech.push(m.Audio.EventID, pcm[:len(pcm)&^1])
		}
	case "interruption":
		v.speech.interrupt(m.Interruption.EventID)
		v.events.personSpoke()
	case "ping":
		v.send(map[string]any{"type": "pong", "event_id": m.Ping.EventID})
	case "user_transcript":
		if m.User.Text != "" {
			v.events.voiceTurn("person", m.User.Text, false)
		}
	case "agent_response":
		if m.Agent.Text != "" {
			v.events.voiceTurn("agent", m.Agent.Text, false)
		}
	case "agent_response_correction":
		v.events.voiceTurn("agent", m.Correction.Text, true)
	case "client_tool_call":
		id := m.Tool.ID
		if id == "" {
			return
		}
		wait := toolWait
		if m.Tool.Name == helpTool {
			wait = helpToolWait
		}
		v.mu.Lock()
		if v.closing.Load() { // close has dropped the timers already
			v.mu.Unlock()
			return
		}
		v.tools[id] = time.AfterFunc(wait, func() {
			defer v.guard("giving up on a tool")
			v.toolResult(id, "No answer in time.", true)
		})
		v.mu.Unlock()
		args := m.Tool.Parameters
		if len(args) == 0 {
			args = json.RawMessage("{}")
		}
		v.events.voiceTool(id, m.Tool.Name, args)
	}
}

// send writes one message; a write that fails ends the socket, and listen says so.
func (v *voiceBridge) send(msg any) {
	data, err := json.Marshal(msg)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(v.ctx, voiceWriteWait)
	defer cancel()
	if v.conn.Write(ctx, websocket.MessageText, data) != nil && !v.closing.Load() {
		_ = v.conn.CloseNow()
	}
}

// toolResult answers a tool once; false when it isn't waiting (already answered or timed out).
func (v *voiceBridge) toolResult(id, result string, isError bool) bool {
	v.mu.Lock()
	timer, ok := v.tools[id]
	delete(v.tools, id)
	v.mu.Unlock()
	if !ok {
		return false
	}
	timer.Stop()
	v.send(map[string]any{"type": "client_tool_result", "tool_call_id": id, "result": result, "is_error": isError})
	return true
}

// sendMic sends the person's sound, one chunk for each 60 ms of the wall clock, until close. Silence
// fills the gaps, so the service can always tell that a turn is over.
func (v *voiceBridge) sendMic() {
	defer v.guard("sending to the voice service")
	const step = 60 * time.Millisecond
	ticker := time.NewTicker(step)
	defer ticker.Stop()
	start, previous := time.Now(), time.Now()
	sent := 0
	for {
		select {
		case <-v.ctx.Done():
			return
		case <-ticker.C:
		}
		if v.closing.Load() {
			return
		}
		now := time.Now()
		if late := (now.Sub(previous) - step).Milliseconds(); late > v.lateMax.Load() {
			v.lateMax.Store(late)
		}
		previous = now
		due := int(now.Sub(start) / step)
		if due-sent > 17 { // over 1 s behind: what is old no longer matters
			sent = due - 1
		}
		for ; sent < due; sent++ {
			v.send(map[string]any{"user_audio_chunk": base64.StdEncoding.EncodeToString(v.mic.chunk(now))})
		}
	}
}

// close ends the socket, at once for this side; the goodbye to the service goes on behind. Safe to repeat.
func (v *voiceBridge) close() {
	if !v.closing.CompareAndSwap(false, true) {
		return
	}
	v.mu.Lock()
	for id, timer := range v.tools {
		timer.Stop()
		delete(v.tools, id)
	}
	v.mu.Unlock()
	go func() {
		defer v.guard("closing the voice service")
		defer v.cancel() // after the goodbye: cancelling a read in progress drops the socket
		_ = v.conn.Close(websocket.StatusNormalClosure, "")
	}()
}
