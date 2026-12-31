// call-test is stage 1 of the WhatsApp voice-call test: does a number linked by QR code HEAR the
// caller when it answers? It links the number, answers calls from an allow list, plays one greeting,
// records the caller and measures what arrived. There is no AI here and it never sends a message.
package main

import (
	"flag"
	"fmt"
	"os"
	"time"

	_ "modernc.org/sqlite" // pure Go: builds with CGO_ENABLED=0
)

const (
	exitOK    = 0
	exitError = 1
	// exitDoNotRestart marks problems a restart cannot fix, usage errors included (systemd: RestartPreventExitStatus=10).
	exitDoNotRestart = 10
)

const usageText = `uso:
  call-test pair    -dir PASTA [-phone NUMERO]
  call-test run     -dir PASTA -allow ARQUIVO -greeting ARQUIVO.wav [-max-minutes 5] [-day-minutes 60] [-dead-after 15s]
  call-test dial    -dir PASTA -to NUMERO -greeting ARQUIVO.wav [-ring 45s] [-max-minutes 2]
  call-test report  -dir PASTA
  call-test analyze ARQUIVO.wav`

func main() {
	restrictFiles()
	redirectStandardLog()
	if len(os.Args) < 2 {
		os.Exit(usageError(""))
	}
	os.Exit(dispatch(os.Args[1], os.Args[2:]))
}

func dispatch(command string, args []string) int {
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	dir := fs.String("dir", "", "pasta do teste (sessão, gravações e contagem de minutos)")
	switch command {
	case "pair":
		phone := fs.String("phone", "", "vincular por código em vez de QR: número do chip, só dígitos")
		if fs.Parse(args) != nil || *dir == "" || fs.NArg() != 0 {
			return usageError("")
		}
		return pair(*dir, onlyDigits(*phone))
	case "run":
		var opts runOptions
		fs.StringVar(&opts.allowPath, "allow", "", "lista de números liberados, um por linha")
		fs.StringVar(&opts.greetingPath, "greeting", "", "frase tocada ao atender (WAV 16 kHz mono 16 bits)")
		maxMinutes := fs.Float64("max-minutes", 5, "duração máxima de cada ligação")
		dayMinutes := fs.Float64("day-minutes", 60, "minutos de ligação por dia")
		fs.DurationVar(&opts.deadAfter, "dead-after", 15*time.Second, "tempo sem áudio até desligar")
		if fs.Parse(args) != nil || *dir == "" || opts.allowPath == "" || opts.greetingPath == "" || fs.NArg() != 0 {
			return usageError("")
		}
		if !(*maxMinutes > 0 && *maxMinutes <= 60) || !(*dayMinutes > 0) || opts.deadAfter <= 0 {
			return usageError("os limites precisam ser maiores que zero (máximo de 60 minutos por ligação)")
		}
		opts.dir = *dir
		opts.maxCall = time.Duration(*maxMinutes * float64(time.Minute))
		opts.dayLimit = time.Duration(*dayMinutes * float64(time.Minute))
		return run(opts)
	case "dial":
		opts := dialOptions{deadAfter: 15 * time.Second}
		to := fs.String("to", "", "número para ligar, com 55 e DDD")
		fs.StringVar(&opts.greetingPath, "greeting", "", "frase tocada quando atendem (WAV 16 kHz mono 16 bits)")
		fs.DurationVar(&opts.ring, "ring", 45*time.Second, "quanto tempo deixar tocando")
		maxMinutes := fs.Float64("max-minutes", 2, "duração máxima da ligação")
		if fs.Parse(args) != nil || *dir == "" || opts.greetingPath == "" || fs.NArg() != 0 {
			return usageError("")
		}
		opts.dir, opts.to = *dir, onlyDigits(*to)
		if len(opts.to) < 10 || opts.ring <= 0 || !(*maxMinutes > 0 && *maxMinutes <= 10) {
			return usageError("confira o número (com 55 e DDD) e os limites")
		}
		opts.maxCall = time.Duration(*maxMinutes * float64(time.Minute))
		return dial(opts)
	case "report":
		if fs.Parse(args) != nil || *dir == "" || fs.NArg() != 0 {
			return usageError("")
		}
		return report(*dir)
	case "analyze":
		if len(args) != 1 {
			return usageError("")
		}
		return analyze(args[0])
	}
	return usageError("")
}

func usageError(why string) int {
	if why != "" {
		fmt.Fprintln(os.Stderr, why)
	}
	fmt.Fprintln(os.Stderr, usageText)
	return exitDoNotRestart
}

// fail prints one line for the person and returns the exit code.
func fail(code int, format string, args ...any) int {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	return code
}
