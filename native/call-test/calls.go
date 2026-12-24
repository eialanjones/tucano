package main

import (
	"sync"
	"time"

	"github.com/purpshell/meowcaller"
)

// calls holds the single call slot.
type calls struct {
	dir       string
	maxCall   time.Duration
	deadAfter time.Duration
	gate      *gate
	usage     *dayUsage
	voice     voice

	mu       sync.Mutex
	active   *session
	stopping bool
	wg       sync.WaitGroup
}

// incoming is meowcaller's OnIncomingCall. It runs on whatsmeow's event dispatch, so it only
// sends the answer or the refusal; everything slow happens in the session's goroutine.
func (c *calls) incoming(call *meowcaller.Call) {
	info, ok := c.gate.take(call.ID())
	if c.isActive(call.ID()) {
		// The same call offered again (a retry from the network): the answer already on its way stands.
		appLog.Info().Msg("Convite repetido da mesma ligação ignorado.")
		return
	}
	if !ok {
		refuse(call, "Ligação recusada: não passou pela lista.")
		return
	}
	if info.video || call.IsVideo() {
		// The library's Answer copies the offer's video flag and has no audio-only option.
		refuse(call, "Ligação de vídeo recusada. Ligue só por voz.")
		return
	}
	remaining := c.usage.remaining()
	if remaining <= 0 {
		refuse(call, "Ligação recusada: os minutos de hoje acabaram.")
		return
	}
	s := newSession(call, info, min(c.maxCall, remaining), remaining < c.maxCall)
	c.mu.Lock()
	if c.stopping || c.active != nil {
		c.mu.Unlock()
		refuse(call, "Linha ocupada: já há uma ligação em andamento.")
		return
	}
	c.active = s
	c.wg.Add(1)
	c.mu.Unlock()

	s.attach(c.voice) // sink, player and callbacks come before Answer
	go c.run(s)
	appLog.Info().Str("final", info.last4).Msg("Atendendo a ligação.")
	if err := call.Answer(); err != nil {
		appLog.Error().Err(err).Msg("Não consegui atender.")
		s.end(reasonAnswerFailed)
	}
}

func refuse(call *meowcaller.Call, message string) {
	appLog.Info().Msg(message)
	if err := call.Reject(); err != nil {
		appLog.Warn().Err(err).Msg("Não consegui avisar a recusa.")
	}
}

// isActive reports whether the slot holds the call with this id.
func (c *calls) isActive(callID string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.active != nil && c.active.call.ID() == callID
}

// release frees the slot. It has one caller, the end of run, so it happens once per session.
func (c *calls) release(s *session) {
	c.mu.Lock()
	if c.active == s {
		c.active = nil
	}
	c.mu.Unlock()
	c.wg.Done()
}

// shutdown hangs up, waits for the recording to be written and refuses anything new.
func (c *calls) shutdown() {
	c.mu.Lock()
	c.stopping = true
	s := c.active
	c.mu.Unlock()
	if s != nil {
		s.end(reasonStopped)
	}
	done := make(chan struct{})
	go func() {
		c.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		appLog.Error().Msg("A ligação não terminou a tempo.")
	}
}
