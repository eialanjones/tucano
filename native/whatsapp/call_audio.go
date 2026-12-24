package main

// The two queues between a call and the voice service: what the voice says, waiting to be played
// into the call, and what the person says, waiting to go up at the pace of a clock. Nothing here
// touches a socket, a disk or the call library, so both sides only ever copy bytes.

import (
	"encoding/binary"
	"sync"
	"time"
)

const (
	pcmRate    = 16000
	frameBytes = pcmRate * 2 * 60 / 1000 // 60 ms of 16-bit mono: the library's frame

	speechMax   = pcmRate * 2 * 180 // the service talks faster than real time: minutes, not seconds
	speechStale = 150 * time.Millisecond

	micMax     = pcmRate * 2 // about 1 s behind, and the oldest goes
	micCushion = 2 * frameBytes
	micStale   = 200 * time.Millisecond
)

// ---------- what the voice says ----------

// speechQueue holds the voice's audio until the call can carry it. While it is shut, nothing is
// taken out: what was said early waits.
type speechQueue struct {
	mu          sync.Mutex
	buf         []byte
	open        bool
	dropThrough int64     // audio of an interrupted turn (event_id up to this) is thrown away
	sealed      bool      // only the apology plays from here on
	quietTill   time.Time // the person is talking: nothing is taken out before this
	lastPush    time.Time
}

func newSpeechQueue() *speechQueue { return &speechQueue{dropThrough: -1} }

func (q *speechQueue) push(eventID int64, pcm []byte) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.sealed || eventID <= q.dropThrough || len(q.buf)+len(pcm) > speechMax {
		return
	}
	q.buf = append(q.buf, pcm...)
	q.lastPush = time.Now()
}

// interrupt drops an interrupted turn. While the queue is shut nothing is dropped: the greeting is not
// yet heard, and an interruption then would empty it.
func (q *speechQueue) interrupt(eventID int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.open || q.sealed {
		return
	}
	q.buf, q.quietTill = nil, time.Time{}
	q.dropThrough = max(q.dropThrough, eventID)
}

// only drops everything, plays this and takes nothing else.
func (q *speechQueue) only(pcm []byte) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.buf = append([]byte(nil), pcm...)
	q.sealed, q.open = true, true
}

// quiet holds what is waiting to be said until then.
func (q *speechQueue) quiet(till time.Time) {
	q.mu.Lock()
	q.quietTill = till
	q.mu.Unlock()
}

func (q *speechQueue) release() {
	q.mu.Lock()
	q.open = true
	q.mu.Unlock()
}

func (q *speechQueue) empty() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.buf) == 0
}

// next is one frame to play, or nil for silence. It never blocks.
func (q *speechQueue) next() []byte {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.open || len(q.buf) == 0 || (!q.sealed && time.Now().Before(q.quietTill)) {
		return nil
	}
	// A tail shorter than a frame waits a moment for the rest of its sentence.
	if len(q.buf) < frameBytes && !q.sealed && time.Since(q.lastPush) < speechStale {
		return nil
	}
	out := make([]byte, frameBytes)
	n := copy(out, q.buf)
	q.buf = q.buf[n:]
	return out
}

// pcmFloats turns 16-bit little-endian samples into the library's floats.
func pcmFloats(pcm []byte) []float32 {
	out := make([]float32, len(pcm)/2)
	for i := range out {
		out[i] = float32(int16(binary.LittleEndian.Uint16(pcm[2*i:]))) / 32768
	}
	return out
}

// ---------- what the person says ----------

type micQueue struct {
	mu       sync.Mutex
	buf      []byte
	primed   bool
	lastPush time.Time
}

// push copies a frame in, of whatever length.
func (q *micQueue) push(frame []float32) {
	pcm := make([]byte, 2*len(frame))
	for i, f := range frame {
		v := min(max(f*32768, -32768), 32767)
		binary.LittleEndian.PutUint16(pcm[2*i:], uint16(int16(v)))
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	q.buf = append(q.buf, pcm...)
	if over := len(q.buf) - micMax; over > 0 {
		q.buf = q.buf[over:]
	}
	q.lastPush = time.Now()
}

// chunk is the next 60 ms to send: the person's sound, or silence where there is none. After running
// dry it waits for a small cushion, so uneven arrival doesn't cut silence into the middle of words.
func (q *micQueue) chunk(now time.Time) []byte {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := make([]byte, frameBytes)
	stale := now.Sub(q.lastPush) > micStale
	if !q.primed && len(q.buf) < micCushion && !stale {
		return out
	}
	if len(q.buf) < frameBytes && !stale {
		q.primed = false
		return out
	}
	n := copy(out, q.buf)
	q.buf = q.buf[n:]
	q.primed = len(q.buf) > 0
	return out
}
