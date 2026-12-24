package main

import (
	"bytes"
	"io"

	"github.com/purpshell/meowcaller"
)

// voice is what a call says and what it does with the caller's audio. Stage 1 plays one greeting
// (recording happens for every call, in recording.go). A conversational bridge replaces this.
type voice interface {
	// Start runs once, when the call's media is up. It must not block.
	Start(player *meowcaller.Player)
	// Heard receives the caller's audio. It must not block or do IO.
	Heard(frame []float32)
	// End runs once when the call is over, also when Start never ran (media never became ready).
	End()
}

type greetingVoice struct{ pcm []byte }

// Start plays the greeting. When it ends the player goes idle and the library sends silence.
func (g greetingVoice) Start(player *meowcaller.Player) {
	player.Play(meowcaller.PCMStream(io.NopCloser(bytes.NewReader(g.pcm))))
}

func (greetingVoice) Heard([]float32) {}

func (greetingVoice) End() {}
