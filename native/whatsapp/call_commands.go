package main

// The call commands of PROTOCOL.md. Without -calls they all answer calls_off.

import (
	"context"
	"encoding/json"
	"net/url"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
)

const (
	codeNoCall           = "no_call"           // the call is over, or never was
	codeVoiceUnavailable = "voice_unavailable" // the voice service was not ready in time
	codeCallsOff         = "calls_off"         // the program takes no calls

	maxCallSeconds = 3600
	maxPolicyIDs   = 5000
)

func registerCalls(srv *Server, c *callCenter, live func() (*whatsmeow.Client, error)) {
	handle := func(cmd string, h func(json.RawMessage) (any, error)) {
		srv.Handle(cmd, func(_ context.Context, raw json.RawMessage) (any, error) {
			if c == nil {
				return nil, perr(codeCallsOff, "this program was not started with -calls")
			}
			return h(raw)
		})
	}

	handle("calls_policy", func(raw json.RawMessage) (any, error) {
		p, err := decode[struct {
			On     bool     `json:"on"`
			All    bool     `json:"all"`
			Chats  []string `json:"chats"`
			Except []string `json:"except"`

			MaxCalls int `json:"maxCalls"` // optional: see callPolicy.slots
		}](raw)
		if err != nil {
			return nil, err
		}
		if len(p.Chats)+len(p.Except) > maxPolicyIDs {
			return nil, perr(codeBadRequest, "too many chats")
		}
		keys := func(ids []string) (map[string]bool, error) {
			out := map[string]bool{}
			for _, id := range ids {
				j, err := parseChat(id)
				if err != nil {
					return nil, err
				}
				if j.Server == types.GroupServer {
					return nil, perr(codeBadRequest, "group calls are not supported")
				}
				out[userKey(j)] = true
			}
			return out, nil
		}
		chats, err := keys(p.Chats)
		if err != nil {
			return nil, err
		}
		except, err := keys(p.Except)
		if err != nil {
			return nil, err
		}
		c.setPolicy(callPolicy{on: p.On, all: p.All, chats: chats, except: except, maxCalls: p.MaxCalls})
		return nil, nil
	})

	handle("call_place", func(raw json.RawMessage) (any, error) {
		p, err := decode[struct {
			Chat string `json:"chat"`
			Ref  string `json:"ref"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if p.Ref == "" || len(p.Ref) > maxRefLen {
			return nil, perr(codeBadRequest, "ref must have 1 to %d characters", maxRefLen)
		}
		chat, bad := parseChat(p.Chat)
		if bad != nil {
			return nil, bad
		}
		if chat.Server == types.GroupServer {
			return nil, perr(codeBadRequest, "group calls are not supported")
		}
		return nil, c.place(chat, p.Ref, live)
	})

	handle("call_answer", func(raw json.RawMessage) (any, error) {
		p, err := decode[struct {
			Call       string          `json:"call"`
			URL        string          `json:"url"`
			Init       json.RawMessage `json:"init"`
			MaxSeconds int             `json:"maxSeconds"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if u, err := url.Parse(p.URL); err != nil || u.Scheme != "wss" || u.Host == "" {
			return nil, perr(codeBadRequest, "url must be a wss:// address")
		}
		var init map[string]any
		if json.Unmarshal(p.Init, &init) != nil || init == nil {
			return nil, perr(codeBadRequest, "init must be a JSON object")
		}
		if p.MaxSeconds < 1 || p.MaxSeconds > maxCallSeconds {
			return nil, perr(codeBadRequest, "maxSeconds must be between 1 and %d", maxCallSeconds)
		}
		s, err := c.find(p.Call)
		if err != nil {
			return nil, err
		}
		return nil, s.answer(p.URL, p.Init, time.Duration(p.MaxSeconds)*time.Second)
	})

	handle("call_hangup", func(raw json.RawMessage) (any, error) {
		p, err := decode[struct {
			Call string `json:"call"`
			Ref  string `json:"ref"` // instead of call: a placed call, or one still being placed
		}](raw)
		if err != nil {
			return nil, err
		}
		if p.Call == "" && p.Ref != "" {
			if len(p.Ref) > maxRefLen {
				return nil, perr(codeBadRequest, "ref must have 1 to %d characters", maxRefLen)
			}
			return nil, c.hangUpRef(p.Ref)
		}
		s, err := c.find(p.Call)
		if err != nil {
			return nil, err
		}
		s.end("requested", "")
		return nil, nil
	})

	handle("call_tool_result", func(raw json.RawMessage) (any, error) {
		p, err := decode[struct {
			Call    string `json:"call"`
			Tool    string `json:"tool"`
			Result  any    `json:"result"`
			IsError bool   `json:"isError"`
		}](raw)
		if err != nil {
			return nil, err
		}
		s, err := c.find(p.Call)
		if err != nil {
			return nil, err
		}
		result, ok := p.Result.(string)
		if !ok {
			data, _ := json.Marshal(p.Result)
			result = string(data)
		}
		s.mu.Lock()
		voice := s.voice
		s.mu.Unlock()
		if voice == nil || !voice.toolResult(p.Tool, result, p.IsError) {
			return nil, perr(codeBadRequest, "that tool is not waiting for a result")
		}
		return nil, nil
	})
}
