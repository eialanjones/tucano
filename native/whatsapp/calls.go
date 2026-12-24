package main

// Calls (PROTOCOL.md, only with -calls): who may be answered, the single call slot, and what happens
// to the call when the connection goes. No method here calls the library while holding a lock.

import (
	"slices"
	"sync"
	"time"

	"github.com/purpshell/meowcaller"
	"go.mau.fi/whatsmeow"
	waLog "go.mau.fi/whatsmeow/util/log"
)

const (
	endWait     = 2500 * time.Millisecond // for a call to hang up before the connection closes
	recentCalls = 64                      // ended calls whose repeated offers are ignored
)

type callCenter struct {
	out *eventQueue
	log waLog.Logger

	mu      sync.Mutex
	policy  callPolicy
	active  *callSession
	closing bool
	recent  *recentSet
	loose   []*callSession // let go while connected: the library's side is freed once the connection goes
}

func newCallCenter(emit func(any), log waLog.Logger) *callCenter {
	return &callCenter{out: newEventQueue(emit), log: log, recent: newRecentSet(recentCalls)}
}

// attach puts calls on a new client, before it connects.
func (c *callCenter) attach(cli *whatsmeow.Client) {
	g := newCallGate(c, cli)
	lib, err := newCallClient(cli, g.allow, c.log)
	if err != nil {
		g.broken.Store(true) // the library's event handler stays on the client: the gate shuts it
		c.out.put(callsStatusEvent{Event: "calls_status", Calls: false, CallsProblem: err.Error()})
		return
	}
	lib.OnIncomingCall(func(call *meowcaller.Call) { c.incoming(g, call) })
}

// incoming runs on whatsmeow's event dispatch, right after the gate let the offer through. It only
// takes the slot and tells the core: nothing is answered and nothing is rejected from here.
func (c *callCenter) incoming(g *callGate, call *meowcaller.Call) {
	defer func() {
		if r := recover(); r != nil {
			c.log.Errorf("panic on an incoming call: %s", redact(toText(r)))
		}
	}()
	caller, ok := g.take(call.ID())
	if !ok {
		return
	}
	if call.IsVideo() {
		c.skipped("video")
		return
	}
	s := newCallSession(c, g.cli, call)
	c.mu.Lock()
	if c.closing || c.active != nil {
		c.mu.Unlock()
		return
	}
	c.active = s
	c.mu.Unlock()
	// The sink goes on while it rings: without one the library piles up sound and hands it over at once later.
	call.Receive(&callSink{s})
	call.OnEnd(s.libraryEnded)
	call.OnMuteState(s.muteState)
	call.OnGroupState(s.groupState)
	c.out.put(callRingingEvent{Event: "call_ringing", Call: s.id, Chat: caller.chat, Phone: caller.phone, At: time.Now().UnixMilli()})
	go s.run()
	if call.State() == meowcaller.CallPhaseEnded {
		s.end("not_answered", "")
	}
}

func (c *callCenter) skipped(reason string) {
	c.out.put(callSkippedEvent{Event: "call_skipped", Reason: reason})
}

// find is the call with this id while it is on.
func (c *callCenter) find(id string) (*callSession, error) {
	c.mu.Lock()
	s := c.active
	c.mu.Unlock()
	if s == nil || s.id != id || s.over() {
		return nil, perr(codeNoCall, "there is no such call")
	}
	return s, nil
}

// release frees the slot. Its one caller is the end of a session's run.
func (c *callCenter) release(s *callSession) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.recent.add(s.id)
	if c.active == s {
		c.active = nil
	}
}

func (c *callCenter) activeOn(cli *whatsmeow.Client) *callSession {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.active == nil || (cli != nil && c.active.cli != cli) {
		return nil
	}
	return c.active
}

// end marks the call on cli (any client, when nil) as over, without waiting for it.
func (c *callCenter) end(cli *whatsmeow.Client, reason string) *callSession {
	s := c.activeOn(cli)
	if s != nil {
		s.end(reason, "")
	}
	return s
}

// keepLoose holds on to a call let go while the connection is up, until its library side can be freed
// (forgetLoose). Ended calls are dropped on the way. s may be nil: then only the ended ones go. No lock is
// held while the library is asked.
func (c *callCenter) keepLoose(s *callSession) {
	c.mu.Lock()
	snap := slices.Clone(c.loose)
	c.mu.Unlock()
	var ended []*callSession
	for _, o := range snap {
		if o.call.State() == meowcaller.CallPhaseEnded {
			ended = append(ended, o)
		}
	}
	keep := s != nil && s.call.State() != meowcaller.CallPhaseEnded
	c.mu.Lock()
	defer c.mu.Unlock()
	c.loose = slices.DeleteFunc(c.loose, func(o *callSession) bool { return slices.Contains(ended, o) })
	if keep {
		c.loose = append(c.loose, s)
	}
}

// forgetLoose frees the library's side of the held calls of cli (all of them when cli is nil), once cli
// is off. A call whose connection is back on stays held. It runs without a word to the phone.
func (c *callCenter) forgetLoose(cli *whatsmeow.Client) {
	c.mu.Lock()
	var mine []*callSession
	for _, o := range c.loose {
		if cli == nil || o.cli == cli {
			mine = append(mine, o)
		}
	}
	c.loose = slices.DeleteFunc(c.loose, func(o *callSession) bool { return slices.Contains(mine, o) })
	c.mu.Unlock()
	for _, o := range mine {
		if o.cli.IsConnected() {
			c.mu.Lock()
			c.loose = append(c.loose, o)
			c.mu.Unlock()
			continue
		}
		o.forget()
	}
}

// wait holds until the ended call has hung up (s may be nil). The function it returns goes after cli has
// disconnected: it frees the library's side of a call that was never answered, without a word to the
// phone, which keeps ringing, and of every call of cli that was let go of while connected.
func (c *callCenter) wait(cli *whatsmeow.Client, s *callSession) (afterDisconnect func()) {
	if s != nil {
		select {
		case <-s.done:
		case <-time.After(endWait):
			c.log.Warnf("a call took too long to end")
		}
	}
	return func() {
		if s != nil {
			select {
			case <-s.done: // a finished call is held in loose if it still needs freeing
			default:
				s.forget() // still running after the wait
			}
		}
		c.forgetLoose(cli)
	}
}

// stop ends the call of cli and waits for it (see wait).
func (c *callCenter) stop(cli *whatsmeow.Client, reason string) func() {
	return c.wait(cli, c.end(cli, reason))
}

// shutdown: the program is stopping. Nothing new is taken, and the call there is ends.
func (c *callCenter) shutdown() {
	c.mu.Lock()
	c.closing = true
	c.mu.Unlock()
	c.stop(nil, "disconnected")()
	c.out.flush(time.Second)
}
