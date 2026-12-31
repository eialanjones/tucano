package main

// Calls this program places. A slot is reserved before dialling; once the library returns the call it
// is a callSession like any other, marked outgoing. Unlike an incoming one, an outgoing call that
// ends unanswered is always hung up: left alone, it would go on ringing the person's phone.

import (
	"context"
	"time"

	"github.com/purpshell/meowcaller"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
)

const (
	placeWait      = 15 * time.Second
	placedRingWait = 45 * time.Second
	acceptedWait   = 10 * time.Second       // picked up: the voice has this long to be ready
	endWordWait    = 200 * time.Millisecond // the library marks a call ended just before it says why
	maxRefLen      = 100

	unknownEnd = "unknown" // the library ended a placed call and never said why
)

const codeBusy = "busy" // every slot is taken

// placement is a call being placed. stopped and placed are guarded by the center's mu.
type placement struct {
	cli     *whatsmeow.Client
	cancel  context.CancelFunc
	done    chan struct{} // closed when call_place is through, a stopped call hung up
	stopped string        // non-empty: end it, for this reason, as soon as it exists
	placed  bool          // its session is in active, which holds the slot from then on
}

// takenLocked counts the slots in use: the calls on, and those still being placed. c.mu held.
func (c *callCenter) takenLocked() int {
	n := len(c.active)
	for _, p := range c.placing {
		if !p.placed {
			n++
		}
	}
	return n
}

// stopPlacingLocked marks the calls still being placed on cli (any, when nil). c.mu held.
func (c *callCenter) stopPlacingLocked(cli *whatsmeow.Client, reason string) {
	for _, p := range c.placing {
		if !p.placed && p.stopped == "" && (cli == nil || p.cli == cli) {
			p.stopped = reason
		}
	}
}

// dialing: call_place is not through for a call of cli.
func (c *callCenter) dialing(cli *whatsmeow.Client) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, p := range c.placing {
		if p.cli == cli {
			return true
		}
	}
	return false
}

// letGo: nothing more is dialled on cli (any, when nil). It returns the placements to wait for.
func (c *callCenter) letGo(cli *whatsmeow.Client) []*placement {
	c.mu.Lock()
	defer c.mu.Unlock()
	if cli == nil || c.libCli == cli {
		c.lib, c.libCli = nil, nil
	}
	c.stopPlacingLocked(cli, "disconnected")
	var waiting []*placement
	for _, p := range c.placing {
		if p.stopped != "" && (cli == nil || p.cli == cli) {
			waiting = append(waiting, p)
		}
	}
	return waiting
}

// place dials chat. live is the client the program is connected with right now.
func (c *callCenter) place(chat types.JID, ref string, live func() (*whatsmeow.Client, error)) error {
	cli, err := live()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), placeWait)
	defer cancel()
	p := &placement{cli: cli, cancel: cancel, done: make(chan struct{})}
	lib, err := c.reserve(ref, p)
	if err != nil {
		return err
	}
	defer func() {
		c.mu.Lock()
		delete(c.placing, ref)
		c.mu.Unlock()
		close(p.done)
	}()
	// The client may have been let go before the reservation: then nothing would end this call.
	if now, err := live(); err != nil || now != cli {
		return perr(codeNotConnected, "the number is not connected")
	}

	// A cancel by the core doesn't cancel ctx: cut while the offer is being written, it could still
	// reach the phone and leave no call to hang up.
	call, err := lib.Call(ctx, chat.String())
	if err != nil {
		c.mu.Lock()
		stopped := p.stopped
		c.mu.Unlock()
		switch stopped {
		case "":
			return perr(codeFailed, "could not place the call: %s", redact(err.Error()))
		case "requested":
			return perr(codeNoCall, "the call was cancelled")
		}
		return perr(codeNotConnected, "the number is not connected")
	}
	s := newCallSession(c, cli, call)
	s.outgoing, s.ref = true, ref
	c.mu.Lock()
	p.placed = true
	c.active[s.id] = s
	stopped := p.stopped
	c.mu.Unlock()
	s.startPlaced(stopped)
	if stopped != "" {
		<-s.done // the hang-up leaves before this counts as done
	}
	return nil
}

// reserve takes a slot for p, and returns the library to dial with.
func (c *callCenter) reserve(ref string, p *placement) (*meowcaller.Client, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	taken := c.placing[ref] != nil
	for _, s := range c.active {
		taken = taken || s.ref == ref
	}
	switch {
	case c.closing || c.libCli != p.cli:
		return nil, perr(codeNotConnected, "the number is not connected")
	case c.lib == nil:
		return nil, perr(codeCallsOff, callsUnavailable)
	case c.cancelled.has(ref):
		return nil, perr(codeNoCall, "the call was cancelled")
	case taken:
		return nil, perr(codeBadRequest, "that ref is already in use")
	case c.takenLocked() >= c.policy.slots():
		return nil, perr(codeBusy, "every call slot is taken")
	}
	c.placing[ref] = p
	return c.lib, nil
}

// hangUpRef ends the call placed, or being placed, under ref.
func (c *callCenter) hangUpRef(ref string) error {
	c.mu.Lock()
	if p := c.placing[ref]; p != nil && !p.placed {
		if p.stopped == "" {
			p.stopped = "requested"
		}
		c.mu.Unlock()
		return nil
	}
	var found *callSession
	for _, s := range c.active {
		if s.ref == ref {
			found = s
		}
	}
	if found == nil {
		c.cancelled.add(ref) // requests run at once: this one may have overtaken its call_place
	}
	c.mu.Unlock()
	if found == nil || found.over() {
		return perr(codeNoCall, "there is no such call")
	}
	found.end("requested", "")
	return nil
}

// startPlaced tells the core of the call, then listens to it. call_placed goes on the queue before
// any callback is registered, so it precedes every other event of the call. stopped: end it at once.
func (s *callSession) startPlaced(stopped string) {
	if stopped != "" {
		s.end(stopped, "")
	}
	s.center.out.put(callPlacedEvent{Event: "call_placed", Ref: s.ref, Call: s.id})
	defer func() { go s.run() }() // even after a panic: run is what hangs up and frees the slot
	defer s.guard("setting up a call")
	s.call.Receive(&callSink{s})
	s.call.OnEnd(s.libraryEnded)
	s.call.OnMuteState(s.muteState)
	s.call.OnGroupState(s.groupState)
	s.call.OnPeerAccept(s.peerAccepted)
	// OnEnd doesn't replay: run looks at State from its first tick, and gives a reason time to arrive.
}

// peerAccepted: the person picked up. The core now connects the voice with call_answer.
func (s *callSession) peerAccepted() {
	defer s.guard("following a call being picked up")
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.reason != "" || !s.acceptAt.IsZero() {
		return
	}
	s.acceptAt = time.Now()
	s.center.out.put(callAcceptedEvent{Event: "call_accepted", Call: s.id})
}

// watchPlacedLocked looks after a placed call until the talk starts. s.mu held.
func (s *callSession) watchPlacedLocked(now time.Time) {
	switch {
	case s.acceptAt.IsZero():
		if now.Sub(s.rangAt) >= placedRingWait {
			s.endLocked("not_answered", "")
		}
	case s.phase != answering && now.Sub(s.acceptAt) >= acceptedWait:
		s.endLocked("failed", "the voice was not ready in time")
	}
}
