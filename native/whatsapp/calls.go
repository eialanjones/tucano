package main

// Calls (PROTOCOL.md, only with -calls): who may be answered, the calls that are on (a few at once,
// each on its own), and what happens to them when the connection goes. No method here calls the
// library while holding a lock.

import (
	"context"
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
	maxHeld     = 3                       // calls on at once, whatever the policy asks for
)

type callCenter struct {
	out *eventQueue
	log waLog.Logger

	mu      sync.Mutex
	policy  callPolicy
	active  map[string]*callSession // by call id
	closing bool
	recent  *recentSet
	busy    *recentSet     // calls already reported as call_busy
	loose   []*callSession // let go while connected: the library's side is freed once the connection goes

	lib       *meowcaller.Client // the library on libCli, the newest client; nil when it couldn't attach
	libCli    *whatsmeow.Client
	placing   map[string]*placement // by ref, until call_place returns
	cancelled *recentSet            // refs hung up before their call_place was seen
}

func newCallCenter(emit func(any), log waLog.Logger) *callCenter {
	return &callCenter{out: newEventQueue(emit), log: log, active: map[string]*callSession{},
		recent: newRecentSet(recentCalls), busy: newRecentSet(recentCalls),
		placing: map[string]*placement{}, cancelled: newRecentSet(recentCalls)}
}

// attach puts calls on a new client, before it connects.
func (c *callCenter) attach(cli *whatsmeow.Client) {
	g := newCallGate(c, cli)
	lib, err := newCallClient(cli, g.allow, c.log)
	c.mu.Lock()
	c.lib, c.libCli = lib, cli // the client before is never dialled on again
	c.mu.Unlock()
	if err != nil {
		g.broken.Store(true) // the library's event handler stays on the client: the gate shuts it
		c.out.put(callsStatusEvent{Event: "calls_status", Calls: false, CallsProblem: err.Error()})
		return
	}
	lib.OnIncomingCall(func(call *meowcaller.Call) { c.incoming(g, call) })
}

// incoming runs on whatsmeow's event dispatch, right after the gate let the offer through. It only
// takes a slot and tells the core: nothing is answered and nothing is rejected from here.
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
	if c.closing || c.active[s.id] != nil {
		c.mu.Unlock()
		return
	}
	if c.takenLocked() >= c.policy.slots() { // the gate has looked already: only a safeguard
		c.mu.Unlock()
		c.tellBusy(s.id, caller)
		return
	}
	c.active[s.id] = s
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

// tellBusy reports, once per call, one the policy allows while every slot is taken. It keeps ringing.
func (c *callCenter) tellBusy(id string, caller callerID) {
	if c.busy.has(id) {
		return
	}
	c.busy.add(id)
	c.out.put(callBusyEvent{Event: "call_busy", Call: id, Chat: caller.chat, Phone: caller.phone, At: time.Now().UnixMilli()})
}

// find is the call with this id while it is on.
func (c *callCenter) find(id string) (*callSession, error) {
	c.mu.Lock()
	s := c.active[id]
	c.mu.Unlock()
	if s == nil || s.over() {
		return nil, perr(codeNoCall, "there is no such call")
	}
	return s, nil
}

// release frees the call's slot. Its one caller is the end of a session's run.
func (c *callCenter) release(s *callSession) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.recent.add(s.id)
	if c.active[s.id] == s {
		delete(c.active, s.id)
	}
}

// activeOn are the calls on cli (on any client, when nil).
func (c *callCenter) activeOn(cli *whatsmeow.Client) []*callSession {
	c.mu.Lock()
	defer c.mu.Unlock()
	var on []*callSession
	for _, s := range c.active {
		if cli == nil || s.cli == cli {
			on = append(on, s)
		}
	}
	return on
}

// end marks the calls on cli (any client, when nil) as over, those still being placed too, without
// waiting for them.
func (c *callCenter) end(cli *whatsmeow.Client, reason string) []*callSession {
	c.mu.Lock()
	c.stopPlacingLocked(cli, reason)
	c.mu.Unlock()
	on := c.activeOn(cli)
	for _, s := range on {
		s.end(reason, "")
	}
	return on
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

// wait holds until the ended calls have hung up, all within one endWait, those still being placed
// too. The function it returns goes after cli has disconnected: it frees the library's side of an
// incoming call that was never answered, without a word to the phone, which keeps ringing, and of
// every call of cli that was let go of while connected.
func (c *callCenter) wait(cli *whatsmeow.Client, calls []*callSession) (afterDisconnect func()) {
	ctx, cancel := context.WithTimeout(context.Background(), endWait)
	defer cancel()
	for _, p := range c.letGo(cli) {
		select {
		case <-p.done:
		case <-ctx.Done():
			p.cancel() // the client goes now: nothing more could be hung up
		}
	}
	for _, s := range calls {
		select {
		case <-s.done:
		case <-ctx.Done():
			select {
			case <-s.done:
			default:
				c.log.Warnf("a call took too long to end")
			}
		}
	}
	return func() {
		for _, s := range calls {
			select {
			case <-s.done: // a finished call is held in loose if it still needs freeing
			default:
				s.forget() // still running after the wait
			}
		}
		c.forgetLoose(cli)
	}
}

// stop ends the calls of cli and waits for them (see wait).
func (c *callCenter) stop(cli *whatsmeow.Client, reason string) func() {
	return c.wait(cli, c.end(cli, reason))
}

// shutdown: the program is stopping. Nothing new is taken, and the calls there are end.
func (c *callCenter) shutdown() {
	c.mu.Lock()
	c.closing = true
	c.mu.Unlock()
	c.stop(nil, "disconnected")()
	c.out.flush(time.Second)
}
