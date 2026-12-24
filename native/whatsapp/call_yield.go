package main

// Giving way: when the person starts talking over the voice, it goes quiet at once, here, without waiting
// for the voice service to notice. Phones hold back their own microphone while sound comes out of them,
// so an attempt to cut in reaches the service too faint to count; with the voice quiet it comes through,
// and the service ends the turn (or, if it was only a noise, the voice goes on from where it was).

import (
	"math"
	"time"
)

const (
	yieldWindow = 6 // frames of 60 ms looked at
	yieldLoud   = 4 // of those, how many must be louder than the room
	yieldFloor  = -42.0
	yieldAbove  = 12.0 // dB over the room's own noise
	yieldTail   = 700 * time.Millisecond
	yieldMax    = 3 * time.Second
	yieldRest   = 1500 * time.Millisecond // after a pause that led to nothing
	yieldJudge  = 2500 * time.Millisecond // the service has this long to show it was speech
	yieldMisses = 3                       // pauses in a row for nothing, and it stops trying on this call
)

// yielder decides from the person's sound alone. The session's lock guards it.
type yielder struct {
	loud     [yieldWindow]bool
	at       int
	room     float64 // the room's noise, in dB
	frames   int
	raised   float64 // after pauses for nothing, it takes more
	since    time.Time
	lastLoud time.Time
	restTill time.Time
	frameAt  time.Time
	pending  bool // a pause not yet shown to be speech
	misses   int
	pauses   int     // for the metrics
	kept     int     // of those, the ones that were speech
	overDb   float64 // the loudest the person was while the voice spoke
}

func newYielder() yielder { return yielder{room: -60, overDb: -99} }

func levelDb(frame []float32) float64 {
	var sum float64
	for _, f := range frame {
		sum += float64(f) * float64(f)
	}
	return 10 * math.Log10(sum/float64(max(len(frame), 1))+1e-10)
}

// heard takes one frame and says until when the voice should be quiet (zero: no change).
func (y *yielder) heard(db float64, speaking bool, now time.Time) time.Time {
	bar := max(yieldFloor, y.room+yieldAbove) + y.raised
	if db > y.room {
		rise := 0.01
		if y.frames++; y.frames < 40 { // the first seconds: learn the room
			rise = 0.1
		}
		y.room += rise * (db - y.room)
	} else {
		y.room += 0.2 * (db - y.room)
	}
	y.settle(now)
	apart := now.Sub(y.frameAt) > 300*time.Millisecond // nothing is sent while they are silent
	y.frameAt = now
	if apart || !speaking {
		y.loud = [yieldWindow]bool{}
	}
	if !speaking {
		return time.Time{}
	}
	y.overDb = max(y.overDb, db)
	y.loud[y.at] = db > bar
	y.at = (y.at + 1) % yieldWindow
	if db > bar {
		y.lastLoud = now
	}
	if y.pending && now.Sub(y.since) < yieldMax {
		return minTime(y.lastLoud.Add(yieldTail), y.since.Add(yieldMax))
	}
	n := 0
	for _, l := range y.loud {
		if l {
			n++
		}
	}
	if n < yieldLoud || y.pending || y.misses >= yieldMisses || now.Before(y.restTill) {
		return time.Time{}
	}
	y.pending, y.since = true, now
	y.pauses++
	return now.Add(yieldTail)
}

// settle: a pause after which nobody turned out to be talking was for nothing.
func (y *yielder) settle(now time.Time) {
	if y.pending && now.Sub(y.lastLoud) > yieldJudge {
		y.pending = false
		y.misses++
		y.raised += 6
		y.restTill = now.Add(yieldRest)
	}
}

// spoke: the service heard words, or cut the voice's turn. The pause was right.
func (y *yielder) spoke() {
	if y.pending {
		y.kept++
	}
	y.pending, y.misses, y.raised = false, 0, 0
	y.loud = [yieldWindow]bool{}
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
