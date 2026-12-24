package main

import (
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/purpshell/meowcaller"
)

const (
	reasonNoAudio        = "sem_audio"
	reasonMaxLength      = "limite_da_ligacao"
	reasonDayLimit       = "limite_do_dia"
	reasonAnswerFailed   = "falha_ao_atender"
	reasonStopped        = "programa_parado"
	reasonBecameGroup    = "virou_grupo"
	reasonPeerEnded      = "desligada_do_outro_lado"
	reasonNeverConnected = "audio_nunca_chegou"
)

const (
	watchEvery = 250 * time.Millisecond
	saveEvery  = 10 * time.Second
	tick       = 20 * time.Millisecond
	// connectGrace is how long a call may run before any audio arrives.
	connectGrace = 40 * time.Second
	// hangupWait bounds the wait for the hang-up, so the peer is released quickly and the files follow.
	hangupWait = 5 * time.Second
)

type interval struct {
	FromSeconds float64 `json:"fromSeconds"`
	ToSeconds   float64 `json:"toSeconds"`
}

// session is one answered call, from just before Answer to the files on disk.
type session struct {
	call       *meowcaller.Call
	info       callerInfo
	start      time.Time
	limit      time.Duration
	limitIsDay bool
	rec        *recording

	once sync.Once
	done chan struct{}

	mu        sync.Mutex
	reason    string
	endedAt   time.Time
	readyAt   time.Time
	muted     bool
	mutedAt   time.Time
	unmutedAt time.Time
	mutes     []interval
}

func newSession(call *meowcaller.Call, info callerInfo, limit time.Duration, limitIsDay bool) *session {
	return &session{call: call, info: info, limit: limit, limitIsDay: limitIsDay, done: make(chan struct{})}
}

// end records why the call ended. The first reason wins; it never blocks.
func (s *session) end(reason string) {
	s.once.Do(func() {
		s.mu.Lock()
		s.reason, s.endedAt = reason, time.Now()
		s.mu.Unlock()
		close(s.done)
	})
}

// attach wires the recording, the player and the callbacks. All of it must precede Answer.
func (s *session) attach(v voice) {
	s.start = time.Now()
	s.rec = newRecording(s.start, s.limit, v)
	player := meowcaller.NewPlayer()
	s.call.Receive(s.rec)
	s.call.Subscribe(player)
	s.call.OnEnd(func(reason string) {
		if reason == "" {
			reason = reasonPeerEnded
		}
		s.end(reason)
	})
	var ready sync.Once
	s.call.OnReady(func() {
		ready.Do(func() {
			s.mu.Lock()
			s.readyAt = time.Now()
			s.mu.Unlock()
			v.Start(player)
		})
	})
	s.call.OnMuteState(s.setMuted)
	s.call.OnGroupState(func(state meowcaller.GroupCallState) {
		if len(state.Participants) > 2 {
			s.end(reasonBecameGroup) // only the listed person may be recorded
		}
	})
	if s.call.State() == meowcaller.CallPhaseEnded {
		s.end(reasonPeerEnded) // ended before OnEnd was registered
	}
}

func (s *session) setMuted(muted bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if muted == s.muted {
		return
	}
	s.muted = muted
	if muted {
		s.mutedAt = time.Now()
		return
	}
	s.unmutedAt = time.Now()
	s.mutes = append(s.mutes, interval{s.mutedAt.Sub(s.start).Seconds(), s.unmutedAt.Sub(s.start).Seconds()})
}

// overdue reports why the watchdog should end the call now, if it should.
func (s *session) overdue(now time.Time, deadAfter time.Duration) string {
	if now.Sub(s.start) >= s.limit {
		if s.limitIsDay {
			return reasonDayLimit
		}
		return reasonMaxLength
	}
	s.rec.mu.Lock()
	frames, heard := s.rec.frames, s.rec.last
	s.rec.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.muted {
		return ""
	}
	// Counted from the answer or the last unmute, whichever is later.
	since := s.start
	if s.unmutedAt.After(since) {
		since = s.unmutedAt
	}
	if frames == 0 {
		if now.Sub(since) > connectGrace {
			return reasonNeverConnected
		}
		return ""
	}
	// After the first audio: the last audio or the unmute, whichever is latest.
	if since.After(heard) {
		heard = since
	}
	if now.Sub(heard) > deadAfter {
		return reasonNoAudio
	}
	return ""
}

// run watches one call until it ends, then hangs up, writes the files and frees the slot.
func (c *calls) run(s *session) {
	defer c.release(s)
	late := make(chan lateness, 1)
	go measureLateness(s.done, late)

	ticker := time.NewTicker(watchEvery)
	defer ticker.Stop()
	var charged time.Duration
	for running := true; running; {
		select {
		case <-s.done:
			running = false
		case now := <-ticker.C:
			if s.call.State() == meowcaller.CallPhaseEnded {
				s.end(reasonPeerEnded)
			} else if why := s.overdue(now, c.deadAfter); why != "" {
				s.end(why)
			} else if spent := now.Sub(s.start); spent-charged >= saveEvery {
				c.usage.add(spent - charged)
				charged = spent
			}
		}
	}
	s.rec.stop() // no audio after the end, even while the hang-up is sent
	s.hangUp()
	c.voice.End()
	result, samples := s.result(<-late)
	c.usage.add(s.endedAt.Sub(s.start) - charged)
	if err := save(c.dir, s, result, samples); err != nil {
		appLog.Error().Err(err).Msg("Não consegui salvar a gravação.")
	}
	appLog.Info().Str("final", result.Who).Float64("segundos", math.Round(result.DurationSeconds)).
		Str("fim", result.EndReason).Str("resultado", result.Verdict).Str("motivo", result.Why).Msg("Ligação encerrada.")
}

// hangUp tells the peer the call is over. It waits at most hangupWait, then the caller goes on.
func (s *session) hangUp() {
	if s.call.State() == meowcaller.CallPhaseEnded {
		return
	}
	sent := make(chan error, 1) // buffered: a late answer must not block the goroutine
	go func() { sent <- s.call.Hangup() }()
	select {
	case err := <-sent:
		if err != nil {
			appLog.Warn().Err(err).Msg("Não consegui avisar o fim da ligação.")
		}
	case <-time.After(hangupWait):
		appLog.Warn().Msg("O aviso de fim da ligação demorou; salvando mesmo assim.")
	}
}

// result is called after end, so reason and endedAt no longer change.
func (s *session) result(late lateness) (callResult, []int16) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := callResult{
		Who:             s.info.last4,
		Start:           s.start.UTC(),
		ReadyDelayMs:    -1,
		DurationSeconds: s.endedAt.Sub(s.start).Seconds(),
		EndReason:       s.reason,
		Muted:           s.mutes,
		LateMaxMs:       late.maxMs,
		LateP99Ms:       late.p99Ms,
	}
	if !s.readyAt.IsZero() {
		r.ReadyDelayMs = s.readyAt.Sub(s.start).Milliseconds()
	}
	if s.muted {
		r.Muted = append(r.Muted, interval{s.mutedAt.Sub(s.start).Seconds(), r.DurationSeconds})
	}
	samples := s.rec.finish(s.endedAt, &r)
	r.speechMeasures = measureSpeech(samples, r.Muted)
	lastUnmute := 0.0
	if !s.unmutedAt.IsZero() {
		lastUnmute = s.unmutedAt.Sub(s.start).Seconds()
	}
	r.Verdict, r.Why = judge(verdictInput{
		duration:           r.DurationSeconds,
		lastFrame:          r.LastFrameAt,
		lastUnmute:         lastUnmute,
		frames:             r.FramesReceived,
		endReason:          r.EndReason,
		mutedAtEnd:         s.muted,
		longestHoleSeconds: r.LongestHoleSeconds,
		speechMeasures:     r.speechMeasures,
		beforeLastFrame:    slicesBefore(samples, r.Muted, r.LastFrameAt),
	})
	return r, samples
}

// save writes the JSON first, then the WAV. Both are attempted, and both errors are returned.
func save(dir string, s *session, result callResult, samples []int16) error {
	folder := filepath.Join(dir, "calls")
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return err
	}
	id := s.call.ID()
	if len(id) > 8 {
		id = id[len(id)-8:]
	}
	base := filepath.Join(folder, result.Start.Format("20060102T150405Z")+"-"+filepath.Base(id))
	jsonErr := writeJSON(base+".json", result)
	wavErr := writeWAV(base+".wav", samples)
	return errors.Join(jsonErr, wavErr)
}

type lateness struct{ maxMs, p99Ms float64 }

// measureLateness shows how late a 20 ms timer fires: a slow server, as opposed to a deaf library.
func measureLateness(done <-chan struct{}, out chan<- lateness) {
	ticker := time.NewTicker(tick)
	defer ticker.Stop()
	var late []float64
	previous := time.Now()
	for {
		select {
		case <-done:
			var l lateness
			if len(late) > 0 {
				slices.Sort(late)
				l = lateness{maxMs: late[len(late)-1], p99Ms: late[len(late)*99/100]}
			}
			out <- l
			return
		case <-ticker.C:
			now := time.Now()
			late = append(late, max(0, float64(now.Sub(previous)-tick)/float64(time.Millisecond)))
			previous = now
		}
	}
}
