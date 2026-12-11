package main

// Groups: the `groups` command, the people a text mentions, and the group names announced as
// `contact` events. Reading and sending in a group go through the same code as a one-to-one chat.

import (
	"context"
	"encoding/json"
	"sync"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
)

type GroupSummary struct {
	Chat         string   `json:"chat"`
	Name         string   `json:"name"`
	Participants []string `json:"participants"`
	Admins       []string `json:"admins"`
}

// groups: the groups this number is in, with their names and members.
func (s *Session) groups(ctx context.Context, _ json.RawMessage) (any, error) {
	cli, err := s.live()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(s.root, actionTimeout)
	defer cancel()
	gs, err := cli.GetJoinedGroups(ctx)
	if err != nil {
		return nil, perr(codeFailed, "could not list the groups: %v", err)
	}
	r := lidResolver{ctx: s.root, dev: cli.Store}
	out := make([]GroupSummary, 0, len(gs))
	for _, g := range gs {
		sum := GroupSummary{Chat: g.JID.String(), Name: g.Name, Participants: []string{}, Admins: []string{}}
		for _, p := range g.Participants {
			id := canonical(r, p.JID, p.PhoneNumber).String()
			sum.Participants = append(sum.Participants, id)
			if p.IsAdmin || p.IsSuperAdmin {
				sum.Admins = append(sum.Admins, id)
			}
		}
		out = append(out, sum)
	}
	return map[string]any{"groups": out}, nil
}

// mentionJIDs turns the mentions of send_text (phone digits or full ids) into ids; nothing else is accepted.
func mentionJIDs(list []string) ([]string, *ProtoError) {
	out := make([]string, 0, len(list))
	for _, m := range list {
		j, pe := parseChat(m)
		if pe != nil || j.Server == types.GroupServer {
			return nil, perr(codeBadRequest, "mentions must be phone numbers or WhatsApp ids of people")
		}
		out = append(out, j.String())
	}
	return out, nil
}

// textMessage: a plain text, or an extended one when it quotes or mentions someone.
func textMessage(text string, ci *waE2E.ContextInfo, mentions []string) *waE2E.Message {
	if len(mentions) > 0 {
		if ci == nil {
			ci = &waE2E.ContextInfo{}
		}
		ci.MentionedJID = mentions
	}
	if ci == nil {
		return &waE2E.Message{Conversation: &text}
	}
	return &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{Text: &text, ContextInfo: ci}}
}

// groupNames remembers the groups whose name was already announced in this process.
type groupNames struct {
	mu   sync.Mutex
	seen map[types.JID]bool
}

// claim is true the first time it is asked for a group; release gives the claim back.
func (g *groupNames) claim(j types.JID) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.seen[j] {
		return false
	}
	if g.seen == nil {
		g.seen = map[types.JID]bool{}
	}
	g.seen[j] = true
	return true
}

func (g *groupNames) release(j types.JID) {
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.seen, j)
}

// announceGroup emits the group's name as a `contact` event, once per process. It never holds
// the message back: the lookup runs on its own.
func (s *Session) announceGroup(cli *whatsmeow.Client, chat types.JID) {
	if chat.Server != types.GroupServer || !s.groupNames.claim(chat) {
		return
	}
	go func() {
		defer s.guard(cli, "reading a group name", false)
		ctx, cancel := context.WithTimeout(s.root, actionTimeout)
		defer cancel()
		info, err := cli.GetGroupInfo(ctx, chat)
		if err != nil || info.Name == "" {
			s.groupNames.release(chat) // try again on the next message
			s.log.Debugf("could not read the name of a group: %v", err)
			return
		}
		if s.current(cli) {
			s.emit(ContactEvent{Event: "contact", Chat: chat.String(), Name: info.Name})
		}
	}()
}
