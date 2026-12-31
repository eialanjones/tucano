package main

// One call, from ringing to its one call_ended. It rings until the core asks for an answer; then the
// voice service is made ready, the call is answered (a placed one was picked up by the person, see
// call_place.go) and a watchdog looks after it. Whatever ends it only records why (end, which never
// blocks); run does the hanging up, once, and frees the slot.

import (
	"context"
	_ "embed"
	"encoding/json"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/purpshell/meowcaller"
	"go.mau.fi/whatsmeow"
)

// "Desculpe, não estou conseguindo te ouvir. Vou te responder por mensagem." (16 kHz mono, 16-bit)
//
//go:embed audio/sorry_pt.pcm
var sorryPCM []byte

const (
	voiceReadyWait = 5 * time.Second
	ringWait       = 100 * time.Second // the caller's phone gives up at about 90 s
	firstFrameWait = 12 * time.Second
	silenceMax     = 20 * time.Second
	hangupWait     = time.Second
	answerWait     = time.Second
	acceptWait     = 10 * time.Second // answered, but the caller's phone never confirms it
	sorryWait      = 8 * time.Second
	drainWait      = 5 * time.Second        // the voice ended the call: what it had said still plays
	drainTail      = 200 * time.Millisecond // and the last frames reach the phone
	settleAccept   = 800 * time.Millisecond
	acceptByHeard  = 300 * time.Millisecond
	gapCounted     = 200 * time.Millisecond
	watchEvery     = 100 * time.Millisecond
)

type callPhase int

const (
	ringing   callPhase = iota
	readying            // call_answer: the voice service is being made ready
	answering           // Answer is under way
	talking
)

type callSession struct {
	center *callCenter
	cli    *whatsmeow.Client
	call   *meowcaller.Call
	id     string

	ctx    context.Context // ends with the call
	cancel context.CancelFunc
	done   chan struct{} // closed when the call has been hung up and its slot freed
	rangAt time.Time

	outgoing bool   // placed by this program: set before anyone else sees the session
	ref      string // the core's name for a placed call; same rule

	mu           sync.Mutex
	phase        callPhase
	reason       string // non-empty: the call is over
	detail       string
	endedAt      time.Time
	voice        *voiceBridge
	answered     chan struct{} // set when the call is engaged, closed when Answer has returned
	held         []any         // what the voice said before call_started
	limit        time.Duration
	answeredAt   time.Time
	muteSeen     bool // the caller's first mute_v2 is what makes the library send its accept
	muted        bool
	acceptAt     time.Time // the accept has gone out, or come in for a placed call
	pulledAt     time.Time // the library first asked for a frame to send
	open         bool      // the voice's audio is being played
	unmutedAt    time.Time
	frames       int
	firstFrame   time.Time
	lastFrame    time.Time
	longestGap   time.Duration
	gaps         int
	yield        yielder
	greeting     bool // the greeting is being said
	greeted      bool // it has been said: from here on the voice gives way
	readyMs      int64
	sorryAt      time.Time // the apology is playing
	voiceDoneAt  time.Time // the voice service closed normally
	voiceEmptyAt time.Time
}

func newCallSession(c *callCenter, cli *whatsmeow.Client, call *meowcaller.Call) *callSession {
	ctx, cancel := context.WithCancel(context.Background())
	return &callSession{center: c, cli: cli, call: call, id: call.ID(), ctx: ctx, cancel: cancel, done: make(chan struct{}), rangAt: time.Now(), readyMs: -1, yield: newYielder()}
}

// end records why the call is over. The first reason wins; it never blocks.
func (s *callSession) end(reason, detail string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.endLocked(reason, detail)
}

// endLocked is end for a caller that holds s.mu.
func (s *callSession) endLocked(reason, detail string) {
	if s.reason == "" {
		s.reason, s.detail, s.endedAt = reason, detail, time.Now()
		s.cancel()
	}
}

// endUnanswered ends the call with this id while it is still ringing here (the person picked it up on
// their phone). A call that is being answered is never ended from here, nor a placed one: its accept
// is the person picking up.
func (s *callSession) endUnanswered(id, reason string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.id == id && s.answered == nil && !s.outgoing {
		s.endLocked(reason, "")
	}
}

func (s *callSession) over() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.reason != ""
}

// guard, deferred first in every goroutine and callback of a call: a panic ends this call only.
func (s *callSession) guard(what string) {
	if r := recover(); r != nil {
		s.panicked(what, r)
	}
}

func (s *callSession) panicked(what string, r any) {
	s.center.log.Errorf("panic while %s: %s\n%s", what, redact(toText(r)), debug.Stack())
	s.end("failed", what+" failed inside the WhatsApp program")
}

// ---------- answering ----------

// answer makes the voice service ready and then takes the call. A service that isn't ready leaves it
// ringing. A placed call is already up: there the talk just starts.
func (s *callSession) answer(url string, init json.RawMessage, limit time.Duration) error {
	s.mu.Lock()
	if s.reason != "" {
		s.mu.Unlock()
		return perr(codeNoCall, "the call is over")
	}
	if s.phase != ringing {
		s.mu.Unlock()
		return perr(codeBadRequest, "the call is already being answered")
	}
	if s.outgoing && s.acceptAt.IsZero() {
		s.mu.Unlock()
		return perr(codeBadRequest, "the call has not been picked up yet")
	}
	s.phase = readying
	s.mu.Unlock()

	started := time.Now()
	ctx, cancel := context.WithTimeout(s.ctx, voiceReadyWait)
	voice, err := dialVoice(ctx, url, init, s)
	cancel()

	s.mu.Lock()
	if s.reason != "" {
		s.mu.Unlock()
		if voice != nil {
			voice.close()
		}
		return perr(codeNoCall, "the call is over")
	}
	if err != nil {
		s.phase = ringing
		s.mu.Unlock()
		return perr(codeVoiceUnavailable, "%s", err.Error()) // dialVoice's own words: never the address
	}
	s.phase, s.voice, s.limit = answering, voice, limit
	s.readyMs = time.Since(started).Milliseconds()
	s.mu.Unlock()

	// The player goes on before Answer (the sink is on since it rang).
	s.call.Play(&callSource{s})
	if s.call.State() == meowcaller.CallPhaseEnded {
		s.libraryEnded("")
		return perr(codeNoCall, "the call is over")
	}
	// From here the call is engaged and finish hangs it up. Both sides decide it under the lock, so a
	// call that ended in the meantime is never answered and never told to stop ringing.
	s.mu.Lock()
	if s.reason != "" {
		s.mu.Unlock()
		return perr(codeNoCall, "the call is over")
	}
	returned := make(chan struct{})
	s.answered = returned
	s.mu.Unlock()
	defer close(returned)

	if !s.outgoing {
		if err := s.call.Answer(); err != nil {
			s.center.log.Warnf("could not answer a call: %s", redact(err.Error()))
			s.end("failed", "could not answer")
			return perr(codeFailed, "could not answer the call")
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.reason != "" {
		return perr(codeNoCall, "the call is over")
	}
	s.phase, s.answeredAt = talking, time.Now()
	if s.muteSeen && s.acceptAt.IsZero() {
		s.acceptAt = s.answeredAt
	}
	go voice.sendMic()
	s.center.out.put(callStartedEvent{Event: "call_started", Call: s.id, Conversation: voice.conversation})
	for _, ev := range s.held {
		s.center.out.put(ev)
	}
	s.held = nil
	return nil
}

// ---------- what the library says (its goroutines) ----------

func (s *callSession) libraryEnded(why string) {
	defer s.guard("ending a call")
	s.mu.Lock()
	answered := !s.answeredAt.IsZero() || (s.outgoing && !s.acceptAt.IsZero())
	s.mu.Unlock()
	switch {
	case strings.HasPrefix(why, "server:"):
		s.end("failed", why)
	case answered:
		s.end("hung_up", "")
	case s.outgoing && why == unknownEnd:
		s.end("failed", "") // it may never have rung
	case s.outgoing && why == "rejected":
		s.end("not_answered", "declined")
	default:
		s.end("not_answered", "")
	}
}

// muteState: the library sends the accept of an answered call right after the first of these.
func (s *callSession) muteState(muted bool) {
	defer s.guard("following the microphone")
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	if !s.outgoing && (s.phase == answering || s.phase == talking) && s.acceptAt.IsZero() {
		s.acceptAt = now
	}
	s.muteSeen = true
	if s.muted && !muted {
		s.unmutedAt = now
	}
	s.muted = muted
}

// groupState: only the person the policy let through is talked to.
func (s *callSession) groupState(state meowcaller.GroupCallState) {
	defer s.guard("following who is on the call")
	if len(state.Participants) > 2 {
		s.end("failed", "it became a group call")
	}
}

type callSink struct{ s *callSession }

func (k *callSink) WriteFrame(frame []float32) error {
	s := k.s
	defer s.guard("receiving audio")
	s.mu.Lock()
	defer s.mu.Unlock()
	// The library may bring sound in while it still rings: none of it counts or is sent.
	if s.phase != talking || s.reason != "" {
		return nil
	}
	now := time.Now()
	if s.frames == 0 {
		s.firstFrame = now
	} else {
		gap := now.Sub(s.lastFrame)
		s.longestGap = max(s.longestGap, gap)
		if gap > gapCounted {
			s.gaps++
		}
	}
	s.frames++
	s.lastFrame = now
	// The person's sound goes up only once the greeting can be heard: an early "Alô?" would interrupt it.
	if s.open {
		s.voice.mic.push(frame)
		speaking := !s.voice.speech.empty()
		s.greeting = s.greeting || speaking
		s.greeted = s.greeted || (s.greeting && !speaking)
		if till := s.yield.heard(levelDb(frame), speaking && s.greeted && s.voiceDoneAt.IsZero() && s.sorryAt.IsZero(), now); !till.IsZero() {
			s.voice.speech.quiet(till)
		}
	}
	return nil
}

func (*callSink) Close() error { return nil }

// callSource is what the call plays: the voice's audio once the person can hear it, silence otherwise.
// It never ends and never blocks.
type callSource struct{ s *callSession }

func (c *callSource) ReadFrame() (frame []float32, err error) {
	s := c.s
	frame = make([]float32, meowcaller.FrameSamples)
	defer s.guard("playing audio")
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.voice == nil || s.reason != "" {
		return frame, nil
	}
	if s.pulledAt.IsZero() {
		s.pulledAt = time.Now()
	}
	if !s.open && s.canBeHeard(time.Now()) {
		s.open = true
		s.voice.speech.release()
	}
	if pcm := s.voice.speech.next(); pcm != nil {
		copy(frame, pcmFloats(pcm))
	}
	return frame, nil
}

func (*callSource) Close() error { return nil }

// canBeHeard: media runs while the phone still rings, so frames being asked for prove nothing. The
// person hears once the accept has gone out and either their sound has come in after it, or a short
// settle has passed. Without an accept nobody can hear, so the queue stays shut. s.mu held.
func (s *callSession) canBeHeard(now time.Time) bool {
	if s.phase != talking || s.acceptAt.IsZero() {
		return false
	}
	if s.lastFrame.Sub(s.acceptAt) >= acceptByHeard {
		return true
	}
	since := s.acceptAt
	if s.pulledAt.After(since) {
		since = s.pulledAt
	}
	return now.Sub(since) >= settleAccept
}

// ---------- what the voice service says ----------

func (s *callSession) voiceTurn(who, text string, fix bool) {
	if who == "person" {
		s.personSpoke()
	}
	s.tell(callTurnEvent{Event: "call_turn", Call: s.id, Who: who, Text: text, Fix: fix})
}

// personSpoke: the service heard them. What it pauses for next starts afresh.
func (s *callSession) personSpoke() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.yield.spoke()
}

func (s *callSession) voiceTool(id, name string, args json.RawMessage) {
	s.tell(callToolEvent{Event: "call_tool", Call: s.id, Tool: id, Name: name, Args: args})
}

// tell sends an event of an answered call; what comes before call_started waits for it.
func (s *callSession) tell(ev any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.reason != "":
	case s.phase == talking:
		s.center.out.put(ev)
	case len(s.held) < 100:
		s.held = append(s.held, ev)
	}
}

func (s *callSession) voiceClosed(normal bool) {
	if !normal {
		s.end("voice_lost", "")
		return
	}
	s.mu.Lock()
	s.voiceDoneAt = time.Now()
	s.mu.Unlock()
}

func (s *callSession) voicePanic(what string, r any) { s.panicked(what, r) }

// ---------- watching and ending ----------

func (s *callSession) run() {
	defer func() {
		defer close(s.done)
		defer s.center.release(s)
		defer s.guard("ending a call")
		s.finish()
	}()
	defer s.guard("watching a call")
	ticker := time.NewTicker(watchEvery)
	defer ticker.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case now := <-ticker.C:
			if s.call.State() == meowcaller.CallPhaseEnded {
				why := ""
				if s.outgoing {
					select { // OnEnd's reason tells a refusal from a decline: let it come first
					case <-s.ctx.Done():
						return
					case <-time.After(endWordWait):
					}
					why = unknownEnd
				}
				s.libraryEnded(why)
				return
			}
			s.watch(now)
		}
	}
}

func (s *callSession) watch(now time.Time) {
	reason, detail := func() (string, string) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.phase != talking {
			if s.outgoing {
				s.watchPlacedLocked(now)
			} else if now.Sub(s.rangAt) > ringWait {
				return "not_answered", ""
			}
			return "", ""
		}
		if now.Sub(s.answeredAt) >= s.limit {
			return "limit", ""
		}
		// No accept went out: nobody can have heard the greeting, so there is no apology either.
		if s.acceptAt.IsZero() && now.Sub(s.answeredAt) >= acceptWait {
			return "failed", "the call never connected"
		}
		if !s.sorryAt.IsZero() {
			if s.drained(now) || now.Sub(s.sorryAt) >= sorryWait {
				return "no_audio", ""
			}
			return "", ""
		}
		if !s.voiceDoneAt.IsZero() {
			since := s.voiceDoneAt
			if s.answeredAt.After(since) {
				since = s.answeredAt
			}
			if s.drained(now) || now.Sub(since) >= drainWait {
				return "agent", ""
			}
			return "", ""
		}
		// Not one frame since answering, muted or not (the first mute state may well say muted).
		if s.frames == 0 {
			if now.Sub(s.answeredAt) >= firstFrameWait {
				s.sorryAt, s.open = now, true
				s.voice.close()
				s.voice.speech.only(sorryPCM)
			}
			return "", ""
		}
		if s.muted {
			return "", ""
		}
		// Counted from the last sound or the last unmute, whichever is latest.
		since := s.lastFrame
		if s.unmutedAt.After(since) {
			since = s.unmutedAt
		}
		if now.Sub(since) >= silenceMax {
			return "no_audio", ""
		}
		return "", ""
	}()
	if reason != "" {
		s.end(reason, detail)
	}
}

// drained: nothing is left to play, and hasn't been for a moment. s.mu held.
func (s *callSession) drained(now time.Time) bool {
	if !s.voice.speech.empty() {
		s.voiceEmptyAt = time.Time{}
		return false
	}
	if s.voiceEmptyAt.IsZero() {
		s.voiceEmptyAt = now
	}
	return now.Sub(s.voiceEmptyAt) >= drainTail
}

// finish runs once, at the end of run: the socket closes, the call is hung up and call_ended goes out.
func (s *callSession) finish() {
	s.end("failed", "") // only if run got here without a reason (a panic)
	s.mu.Lock()
	voice, answered := s.voice, s.answered
	s.mu.Unlock()
	if voice != nil {
		voice.close()
	}
	if answered != nil {
		select {
		case <-answered: // hanging up while Answer is under way would race the library
		case <-time.After(answerWait):
		}
		s.hangUp()
	} else if s.outgoing || !s.cli.IsConnected() {
		// A placed call left alone would go on ringing. Not connected: this only frees the library's side.
		s.hangUp()
	} else {
		s.center.keepLoose(s) // let go while connected: freed when the connection goes (callCenter.wait)
	}

	s.mu.Lock()
	ev := callEndedEvent{Event: "call_ended", Call: s.id, Reason: s.reason, Detail: s.detail, Metrics: s.metrics()}
	if !s.answeredAt.IsZero() && s.endedAt.After(s.answeredAt) {
		ev.Seconds = int64(s.endedAt.Sub(s.answeredAt).Round(time.Second) / time.Second)
	}
	s.mu.Unlock()
	s.center.out.put(ev)
}

// forget frees the library's side of a call still unanswered after the wait (see callCenter.wait).
func (s *callSession) forget() {
	defer s.guard("closing a call")
	s.mu.Lock()
	unanswered := s.answered == nil
	s.mu.Unlock()
	if unanswered && (s.outgoing || !s.cli.IsConnected()) {
		s.hangUp()
	}
}

// hangUp waits only a moment: the library ends the call on this side before it tells the phone.
func (s *callSession) hangUp() {
	if s.call.State() == meowcaller.CallPhaseEnded {
		return
	}
	sent := make(chan struct{})
	go func() {
		defer close(sent)
		defer s.guard("hanging up")
		if err := s.call.Hangup(); err != nil {
			s.center.log.Debugf("could not tell the phone the call ended: %s", redact(err.Error()))
		}
	}()
	select {
	case <-sent:
	case <-time.After(hangupWait):
		s.center.log.Warnf("hanging up is taking long")
	}
}

// metrics: s.mu held.
func (s *callSession) metrics() callMetrics {
	m := callMetrics{OverDb: -99, Frames: s.frames, FirstFrameMs: -1, LastFrameMs: -1, LongestGapMs: s.longestGap.Milliseconds(), Gaps: s.gaps, VoiceReadyMs: s.readyMs}
	if s.voice != nil {
		m.LateMaxMs = s.voice.lateMax.Load()
		m.Pauses, m.PausesKept, m.OverDb = s.yield.pauses, s.yield.kept, int(s.yield.overDb)
	}
	if s.frames > 0 && !s.answeredAt.IsZero() {
		m.FirstFrameMs = max(0, s.firstFrame.Sub(s.answeredAt).Milliseconds())
		m.LastFrameMs = max(0, s.lastFrame.Sub(s.answeredAt).Milliseconds())
	}
	return m
}
