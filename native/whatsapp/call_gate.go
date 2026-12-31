package main

// The offer gate: the only calls this program engages with are one-to-one voice calls of a person
// the policy lets through, as many at once as it says. Everything else is left alone (nothing is
// sent, the phone keeps ringing). It runs on whatsmeow's event dispatch and decides from memory and
// the stored ids. No phone number is ever logged.

import (
	"context"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/purpshell/meowcaller"
	"go.mau.fi/whatsmeow"
	waBinary "go.mau.fi/whatsmeow/binary"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

const lookupWait = 500 * time.Millisecond

// callPolicy: who may be answered, keyed by userKey. The zero value answers nobody.
type callPolicy struct {
	on, all       bool
	chats, except map[string]bool
	maxCalls      int // at once; see slots
}

// slots is how many calls may be on at once: at least one, at most maxHeld.
func (p callPolicy) slots() int { return min(max(p.maxCalls, 1), maxHeld) }

// userKey is how an id of the policy and a caller are compared. Brazilian mobiles are often known
// without their ninth digit, so both forms make one key. Never sent anywhere.
func userKey(j types.JID) string {
	u := j.User
	if j.Server == types.DefaultUserServer && len(u) == 13 && u[:2] == "55" && u[4] == '9' {
		u = u[:4] + u[5:]
	}
	return u + "@" + j.Server
}

func (c *callCenter) setPolicy(p callPolicy) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.policy = p
}

// callerID: the person as call_ringing names them.
type callerID struct {
	chat, phone string
}

// allows: pn and lid are the caller's ids (either may be empty). Without a phone, only a hidden id
// that the policy names itself is answered: "all but except" can't be checked against it.
func (p callPolicy) allows(pn, lid types.JID) (caller callerID, reason string) {
	listed := func(set map[string]bool) bool {
		return (!pn.IsEmpty() && set[userKey(pn)]) || (!lid.IsEmpty() && set[userKey(lid)])
	}
	if pn.IsEmpty() {
		if p.on && !p.all && !lid.IsEmpty() && p.chats[userKey(lid)] {
			return callerID{chat: lid.String()}, ""
		}
		return callerID{}, "unknown_caller"
	}
	if !p.on || (p.all && listed(p.except)) || (!p.all && !listed(p.chats)) {
		return callerID{}, "policy"
	}
	return callerID{chat: pn.String(), phone: pn.User}, ""
}

type offerExtra struct {
	id    string
	alt   types.JID
	group bool
	dead  bool // already over, or too old to answer: the library ignores it
}

type callGate struct {
	center *callCenter
	cli    *whatsmeow.Client
	broken atomic.Bool

	mu       sync.Mutex
	extra    offerExtra // of the offer being looked at
	admitted map[string]callerID
}

// newCallGate must be made BEFORE the library goes on the client: whatsmeow runs handlers in the
// order they were added, and the offer's phone alternative has to be here when the gate is asked.
func newCallGate(center *callCenter, cli *whatsmeow.Client) *callGate {
	g := &callGate{center: center, cli: cli, admitted: map[string]callerID{}}
	cli.AddEventHandler(g.onEvent)
	return g
}

// onEvent sees what the phone does with a call: an accept, or an offer that says the call already
// ended there. It runs on whatsmeow's dispatch and never blocks.
func (g *callGate) onEvent(evt any) {
	switch e := evt.(type) {
	case *events.CallOffer:
		ended := callEndedOnPhone(e.Data)
		if ended {
			g.pickedUp(e.CallID)
		}
		g.mu.Lock()
		g.extra = offerExtra{id: e.CallID, alt: e.CallCreatorAlt, group: !e.GroupJID.IsEmpty(), dead: ended || staleOffer(e.Data)}
		g.mu.Unlock()
	case *events.CallAccept:
		g.pickedUp(e.CallID)
	}
}

// callEndedOnPhone: the offer carries that the call is already over (picked up or declined elsewhere).
func callEndedOnPhone(data *waBinary.Node) bool {
	if data == nil {
		return false
	}
	ag := data.AttrGetter()
	return ag.OptionalString("is_call_ended") == "1" || ag.OptionalString("terminate_reason") != ""
}

// staleOffer: replayed from the offline queue after the caller has given up (the library's own rule).
func staleOffer(data *waBinary.Node) bool {
	if data == nil {
		return false
	}
	elapsed, err := strconv.Atoi(data.AttrGetter().OptionalString("e"))
	return err == nil && elapsed > 90
}

// pickedUp ends the call with this id if it still rings here: the person answered it on their phone.
func (g *callGate) pickedUp(callID string) {
	for _, s := range g.center.activeOn(g.cli) {
		s.endUnanswered(callID, "not_answered") // only the one with this id
	}
}

func (g *callGate) allow(offer meowcaller.Offer) (ok bool) {
	defer func() {
		if r := recover(); r != nil {
			g.center.log.Errorf("panic looking at a call: %s", redact(toText(r)))
			ok = false
		}
	}()
	if g.broken.Load() {
		return false
	}
	g.mu.Lock()
	extra := g.extra
	g.mu.Unlock()
	if extra.id != offer.CallID {
		extra = offerExtra{}
	}
	c := g.center
	c.mu.Lock()
	policy, held, full, closing := c.policy, c.active[offer.CallID] != nil, c.takenLocked() >= c.policy.slots(), c.closing
	c.mu.Unlock()
	// The same call offered again must not reach the library: it would replace the call already held.
	if closing || held || c.recent.has(offer.CallID) {
		return false
	}
	reason := ""
	var caller callerID
	switch {
	case offer.Group || extra.group:
		reason = "group"
	case offer.Video:
		reason = "video"
	default:
		pn, lid, sure := g.identify(offer, extra.alt)
		if !sure {
			reason = "unknown_caller"
		} else {
			caller, reason = policy.allows(pn, lid)
		}
	}
	if reason != "" {
		c.skipped(reason)
		return false
	}
	if full {
		if !extra.dead {
			c.tellBusy(offer.CallID, caller)
		}
		return false
	}
	g.mu.Lock()
	clear(g.admitted) // one offer at a time: an older one the library gave up on goes
	g.admitted[offer.CallID] = caller
	g.mu.Unlock()
	return true
}

func (g *callGate) take(callID string) (callerID, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	caller, ok := g.admitted[callID]
	delete(g.admitted, callID)
	return caller, ok
}

// identify returns the caller's phone id and hidden id, as far as they can be told. sure is false
// when the sender and the call's creator are different people. The offer's phone alternative stands
// in only where the store has no number and the sender is the creator itself.
func (g *callGate) identify(offer meowcaller.Offer, alt types.JID) (pn, lid types.JID, sure bool) {
	ctx, cancel := context.WithTimeout(context.Background(), lookupWait)
	defer cancel()
	from := offer.From.ToNonAD()
	creator := offer.Creator.ToNonAD()
	sameID := creator.IsEmpty() || creator == from
	phoneID := func(j types.JID) types.JID {
		switch j.Server {
		case types.DefaultUserServer:
			return j
		case types.HiddenUserServer:
			if found, err := g.cli.Store.LIDs.GetPNForLID(ctx, j); err == nil && !found.IsEmpty() {
				return found.ToNonAD()
			}
		}
		return types.EmptyJID
	}
	pn = phoneID(from)
	if pn.IsEmpty() && sameID && alt.Server == types.DefaultUserServer {
		pn = alt.ToNonAD()
	}
	if !sameID {
		other := phoneID(creator)
		if other.IsEmpty() && alt.Server == types.DefaultUserServer {
			other = alt.ToNonAD()
		}
		if pn.IsEmpty() || other.IsEmpty() || userKey(pn) != userKey(other) {
			return types.EmptyJID, types.EmptyJID, false
		}
	}
	if from.Server == types.HiddenUserServer {
		lid = from
	} else if !pn.IsEmpty() {
		if found, err := g.cli.Store.LIDs.GetLIDForPN(ctx, pn); err == nil {
			lid = found.ToNonAD()
		}
	}
	return pn, lid, true
}
