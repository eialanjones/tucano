package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"text/tabwriter"
	"time"
)

// callResult is the .json written next to each recording.
type callResult struct {
	Who             string    `json:"who"` // last 4 digits
	Start           time.Time `json:"start"`
	ReadyDelayMs    int64     `json:"readyDelayMs"` // -1: media never became ready
	DurationSeconds float64   `json:"durationSeconds"`
	EndReason       string    `json:"endReason"`
	FramesReceived  int       `json:"framesReceived"`
	SamplesReceived int       `json:"samplesReceived"`
	FirstFrameAt    float64   `json:"firstFrameAtSeconds"` // -1: none
	LastFrameAt     float64   `json:"lastFrameAtSeconds"`  // -1: none
	LongestGapMs    int64     `json:"longestGapMs"`        // includes last frame to hang-up
	// LongestHoleSeconds is the longest pause between frames that is not inside a mute.
	LongestHoleSeconds float64    `json:"longestHoleSeconds"`
	GapsOver200ms      int        `json:"gapsOver200ms"`
	Gaps               []gap      `json:"gaps,omitempty"`
	Muted              []interval `json:"muted,omitempty"`
	LateMaxMs          float64    `json:"schedulingLateMaxMs"`
	LateP99Ms          float64    `json:"schedulingLateP99Ms"`
	speechMeasures
	Verdict string `json:"verdict"`
	Why     string `json:"why"`
}

// report prints one line per recorded call.
func report(dir string) int {
	files, err := filepath.Glob(filepath.Join(dir, "calls", "*.json"))
	if err != nil {
		return fail(exitError, "Não consegui ler as ligações: %v", err)
	}
	if len(files) == 0 {
		fmt.Println("Nenhuma ligação registrada ainda.")
		return exitOK
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(w, "QUANDO\tFINAL\tDURAÇÃO\tQUADROS\tMAIOR BURACO\tBURACOS\tCOM VOZ\tSEM VOZ\tATRASO\tFIM\tRESULTADO\tPOR QUÊ")
	for _, path := range files {
		var r callResult
		data, err := os.ReadFile(path)
		if err == nil {
			err = json.Unmarshal(data, &r)
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "Não consegui ler %s: %v\n", filepath.Base(path), err)
			continue
		}
		fmt.Fprintf(w, "%s\t%s\t%.0f s\t%d\t%.1f s\t%d\t%.0f s\t%.0f s\t%.0f ms\t%s\t%s\t%s\n",
			r.Start.Local().Format("02/01 15:04:05"), r.Who, r.DurationSeconds, r.FramesReceived,
			float64(r.LongestGapMs)/1000, r.GapsOver200ms, r.SpeechSeconds, r.LongestQuietSeconds,
			r.LateP99Ms, r.EndReason, r.Verdict, r.Why)
	}
	if err := w.Flush(); err != nil {
		return exitError
	}
	fmt.Println("\nBURACOS: pausas acima de 0,2 s sem áudio chegando. ATRASO: quanto o servidor se atrasou (p99).")
	return exitOK
}
