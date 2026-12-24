package main

import (
	"fmt"
	"math"

	"github.com/purpshell/meowcaller"
)

const (
	windowSamples = meowcaller.SampleRate / 50 // 20 ms
	windowSeconds = 0.02
	// speechRMS is about -41 dBFS: phone speech sits well above it, line noise well below.
	speechRMS          = 300.0
	sliceSeconds       = 10.0
	speechPerSlice     = 1.0
	minSlicesShare     = 0.6
	minCallSeconds     = 60.0
	maxDeadTailSeconds = 3.0
	// minHeardSeconds is how long the caller must have been heard before a stop can be "conferir".
	minHeardSeconds = 30.0
	maxHoleSeconds  = 3.0
)

const (
	verdictHeard    = "ouviu"
	verdictNotHeard = "não ouviu"
	verdictShort    = "curta demais"
	verdictCheck    = "conferir"
)

type speechMeasures struct {
	SpeechSeconds       float64 `json:"speechSeconds"`
	LongestQuietSeconds float64 `json:"longestQuietSeconds"`
	Slices              int     `json:"slices"`
	SlicesWithSpeech    int     `json:"slicesWithSpeech"`
}

// measureSpeech finds speech by energy, on a recording whose sample index is call time.
// Muted time is silence by design: its windows are skipped, and a slice more than half muted is
// not counted at all.
func measureSpeech(samples []int16, muted []interval) speechMeasures {
	windows := len(samples) / windowSamples
	mask := mutedWindows(windows, muted)
	perSlice := int(sliceSeconds * meowcaller.SampleRate / float64(windowSamples))
	var m speechMeasures
	var quiet, longestQuiet, spoken int
	var inSlice, mutedInSlice, sliceWindows int
	for i := range windows {
		sliceWindows++
		switch {
		case mask[i]:
			mutedInSlice++
		case windowRMS(samples[i*windowSamples:(i+1)*windowSamples]) >= speechRMS:
			spoken++
			inSlice++
			quiet = 0
		default:
			quiet++
			longestQuiet = max(longestQuiet, quiet)
		}
		// A final slice shorter than half counts for nothing.
		last := i == windows-1
		if (i+1)%perSlice == 0 || last && (i+1)%perSlice >= perSlice/2 {
			if 2*mutedInSlice <= sliceWindows {
				m.Slices++
				if float64(inSlice)*windowSeconds >= speechPerSlice {
					m.SlicesWithSpeech++
				}
			}
			inSlice, mutedInSlice, sliceWindows = 0, 0, 0
		}
	}
	m.SpeechSeconds = float64(spoken) * windowSeconds
	m.LongestQuietSeconds = float64(longestQuiet) * windowSeconds
	return m
}

// windowRMS is the root mean square level of one window of samples.
func windowRMS(window []int16) float64 {
	var sum float64
	for _, s := range window {
		sum += float64(s) * float64(s)
	}
	return math.Sqrt(sum / float64(len(window)))
}

// mutedWindows marks the 20 ms windows that fall inside a muted interval.
func mutedWindows(windows int, muted []interval) []bool {
	mask := make([]bool, windows)
	for _, iv := range muted {
		from := max(0, int(iv.FromSeconds/windowSeconds))
		to := min(windows, int(math.Ceil(iv.ToSeconds/windowSeconds)))
		for i := from; i < to; i++ {
			mask[i] = true
		}
	}
	return mask
}

// slicesBefore measures only the 10 s slices that start before t seconds.
func slicesBefore(samples []int16, muted []interval, t float64) speechMeasures {
	if t <= 0 {
		return speechMeasures{}
	}
	cut := int(math.Ceil(t/sliceSeconds) * sliceSeconds * meowcaller.SampleRate)
	return measureSpeech(samples[:min(cut, len(samples))], muted)
}

// mostlySpeech is true when at least minSlicesShare of the measured slices have speech.
// No slices at all is never enough.
func mostlySpeech(m speechMeasures) bool {
	return m.Slices > 0 && float64(m.SlicesWithSpeech) >= minSlicesShare*float64(m.Slices)
}

// verdictInput is what judge decides from. Times are seconds from the answer.
type verdictInput struct {
	duration           float64
	lastFrame          float64 // -1 when nothing arrived
	lastUnmute         float64 // 0 when never unmuted
	frames             int
	endReason          string
	mutedAtEnd         bool
	longestHoleSeconds float64
	speechMeasures     speechMeasures // the whole call
	beforeLastFrame    speechMeasures // only the slices that start before lastFrame
}

// judge decides whether the caller was heard. Deafness is checked before length: the known library
// bug (a few near-silent frames, then nothing) is ended by the watchdog long before 60 s.
// The tail is measured from the later of the last frame and the last unmute; a call muted at its
// end is excused.
func judge(in verdictInput) (verdict, why string) {
	m := in.speechMeasures
	tail := in.duration - max(in.lastFrame, in.lastUnmute)
	switch {
	case in.frames == 0:
		return verdictNotHeard, "nenhum áudio chegou"
	case in.duration >= 10 && m.SpeechSeconds < speechPerSlice:
		return verdictNotHeard, "quase só silêncio na gravação"
	case in.endReason == reasonNoAudio || (!in.mutedAtEnd && tail > maxDeadTailSeconds):
		return stoppedEarly(in, tail)
	case in.duration < minCallSeconds:
		return verdictShort, fmt.Sprintf("durou %.0f s; são precisos 60", in.duration)
	case !mostlySpeech(m):
		return verdictNotHeard, fmt.Sprintf("voz em só %d de %d trechos de 10 s", m.SlicesWithSpeech, m.Slices)
	case in.longestHoleSeconds > maxHoleSeconds:
		return verdictCheck, fmt.Sprintf("ouviu, mas com um buraco de %.1f s sem áudio", in.longestHoleSeconds)
	}
	return verdictHeard, fmt.Sprintf("voz em %d de %d trechos de 10 s", m.SlicesWithSpeech, m.Slices)
}

// stoppedEarly handles audio that stopped before the end. It is "conferir" when the caller was
// clearly heard until then, because a dropped internet connection looks the same from here.
func stoppedEarly(in verdictInput, tail float64) (string, string) {
	if in.lastFrame >= minHeardSeconds && mostlySpeech(in.beforeLastFrame) {
		return verdictCheck, fmt.Sprintf("ouviu bem até %.0f s e o áudio parou; a internet caiu?", in.lastFrame)
	}
	if in.endReason == reasonNoAudio {
		return verdictNotHeard, "o áudio parou de chegar e o programa desligou"
	}
	return verdictNotHeard, fmt.Sprintf("o áudio parou %.0f s antes do fim", tail)
}

// analyze runs the same speech measures on any WAV.
func analyze(path string) int {
	pcm, err := readWAV(path)
	if err != nil {
		return fail(exitError, "Não consegui ler o arquivo: %v", err)
	}
	samples := samplesFromBytes(pcm)
	duration := float64(len(samples)) / meowcaller.SampleRate
	m := measureSpeech(samples, nil)
	frames := 0
	if len(samples) > 0 {
		frames = 1
	}
	verdict, why := judge(verdictInput{duration: duration, lastFrame: duration, frames: frames, speechMeasures: m})
	fmt.Printf("duração:                 %.1f s\n", duration)
	fmt.Printf("tempo com voz:           %.1f s\n", m.SpeechSeconds)
	fmt.Printf("maior trecho sem voz:    %.1f s\n", m.LongestQuietSeconds)
	fmt.Printf("trechos de 10 s com voz: %d de %d\n", m.SlicesWithSpeech, m.Slices)
	fmt.Printf("resultado:               %s (%s)\n", verdict, why)
	fmt.Println("Obs.: num arquivo solto não dá para saber se o áudio parou antes do fim.")
	return exitOK
}
