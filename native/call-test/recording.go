package main

// What WriteFrame tells us, from engine_media.go and audio_playout.go of the pinned library:
// on a 1:1 call it is driven by packets only. It runs after an RTP packet of the caller was
// authenticated and decoded (one packet late, after about 3 packets of prefill). Nothing is
// synthesized on a timer when packets stop, so "time since the last WriteFrame" is a true signal
// for the watchdog. A gap between packets is NOT filled (alignAudioFrame pads at most one frame),
// so the sample count is not call time: the recording below places audio on the wall clock and
// fills the holes with silence. (Only group calls mix on a timer, and those are refused.)

import (
	"sync"
	"time"

	"github.com/purpshell/meowcaller"
)

const (
	longGap        = 200 * time.Millisecond
	maxListedGaps  = 500
	samplesPerGap  = int(longGap * meowcaller.SampleRate / time.Second)
	recordingSlack = 2 * time.Second
)

type gap struct {
	AtSeconds float64 `json:"atSeconds"`
	Millis    int64   `json:"ms"`
}

// recording is the call's AudioSink: it keeps the audio in memory and times every frame.
type recording struct {
	start time.Time
	voice voice

	mu          sync.Mutex
	closed      bool
	pcm         []int16 // capacity is the longest call: never grows
	frames      int
	samples     int
	first, last time.Time
	longest     time.Duration
	gaps        []gap // every pause over longGap, so the longest unmuted one is exact
}

func newRecording(start time.Time, limit time.Duration, v voice) *recording {
	capacity := int((limit + recordingSlack) * meowcaller.SampleRate / time.Second)
	return &recording{start: start, voice: v, pcm: make([]int16, 0, capacity)}
}

// WriteFrame runs under library locks: memory only.
func (r *recording) WriteFrame(frame []float32) error {
	now := time.Now()
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	if r.frames == 0 {
		r.first = now
	} else {
		since := now.Sub(r.last)
		r.longest = max(r.longest, since)
		if since > longGap {
			r.gaps = append(r.gaps, gap{AtSeconds: r.last.Sub(r.start).Seconds(), Millis: since.Milliseconds()})
		}
	}
	r.last = now
	r.frames++
	r.samples += len(frame)
	// Where this frame belongs on the wall clock. Small drifts are normal jitter.
	position := int(now.Sub(r.start)*meowcaller.SampleRate/time.Second) - len(frame)
	if position-len(r.pcm) > samplesPerGap || (r.frames == 1 && position > len(r.pcm)) {
		r.pad(position)
	}
	for _, s := range frame[:min(len(frame), cap(r.pcm)-len(r.pcm))] {
		r.pcm = append(r.pcm, int16(max(-32768, min(32767, s*32768))))
	}
	r.mu.Unlock()
	r.voice.Heard(frame)
	return nil
}

// pad extends the recording with silence up to n samples. r.mu must be held.
func (r *recording) pad(n int) {
	n = min(n, cap(r.pcm))
	if n <= len(r.pcm) {
		return
	}
	from := len(r.pcm)
	r.pcm = r.pcm[:n]
	clear(r.pcm[from:])
}

// Close is called by the library when the call ends; finish does the real work.
func (r *recording) Close() error { return nil }

// stop takes no more audio. It runs at the end of the call, before the hang-up is sent.
func (r *recording) stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
}

// longestHole is the longest pause between frames that does not touch a muted interval.
func longestHole(gaps []gap, muted []interval) float64 {
	var longest float64
	for _, g := range gaps {
		from := g.AtSeconds
		to := from + float64(g.Millis)/1000
		if !touchesMute(from, to, muted) {
			longest = max(longest, float64(g.Millis)/1000)
		}
	}
	return longest
}

// touchesMute reports whether [from, to] overlaps one of the muted intervals.
func touchesMute(from, to float64, muted []interval) bool {
	for _, m := range muted {
		if from < m.ToSeconds && to > m.FromSeconds {
			return true
		}
	}
	return false
}

// finish stops the recording and fills in the audio measures for a call that ended at end.
// result.Muted must already be set: holes inside a mute do not count.
func (r *recording) finish(end time.Time, result *callResult) []int16 {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	total := int(end.Sub(r.start) * meowcaller.SampleRate / time.Second)
	r.pad(total) // silence until the hang-up, so a deaf tail shows up
	r.pcm = r.pcm[:max(0, min(total, len(r.pcm)))]

	result.FramesReceived, result.SamplesReceived = r.frames, r.samples
	result.FirstFrameAt, result.LastFrameAt = -1, -1
	longest := end.Sub(r.start) // no frame at all: the whole call is one hole
	if r.frames > 0 {
		result.FirstFrameAt = r.first.Sub(r.start).Seconds()
		result.LastFrameAt = max(0, r.last.Sub(r.start).Seconds())
		longest = max(r.longest, end.Sub(r.last))
	}
	result.LongestGapMs = longest.Milliseconds()
	result.LongestHoleSeconds = longestHole(r.gaps, result.Muted)
	result.GapsOver200ms = len(r.gaps)
	result.Gaps = r.gaps[:min(len(r.gaps), maxListedGaps)]
	return r.pcm
}
