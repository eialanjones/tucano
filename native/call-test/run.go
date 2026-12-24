package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/purpshell/meowcaller"
	"go.mau.fi/whatsmeow"
)

type runOptions struct {
	dir, allowPath, greetingPath string
	maxCall, dayLimit, deadAfter time.Duration
}

// run connects a linked number and answers calls from the allow list until told to stop.
func run(opts runOptions) int {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	ctx := context.Background()

	greeting, err := readWAV(opts.greetingPath)
	if err != nil {
		return fail(exitDoNotRestart, "Não consegui usar a frase gravada: %v", err)
	}
	allowed, err := readAllowList(opts.allowPath)
	if err != nil || len(allowed) == 0 {
		return fail(exitDoNotRestart, "A lista de números liberados está vazia ou não abre.")
	}
	db, dev, err := openSession(ctx, opts.dir)
	if err != nil {
		return fail(exitError, "Não consegui abrir a sessão: %v", err)
	}
	defer db.Close()
	usage, err := loadUsage(opts.dir, opts.dayLimit)
	if err != nil {
		return fail(exitDoNotRestart, "Não consegui ler a contagem de minutos (usage.json): %v", err)
	}

	cli := whatsmeow.NewClient(dev, whatsmeowLog())
	cli.EnableAutoReconnect = true
	cli.InitialAutoReconnect = true
	g := newGate(cli, opts.allowPath) // before meowcaller.NewClient, see newGate
	// Never add meowcaller.WithDiagnostics: it dumps keys and audio.
	caller := meowcaller.NewClient(cli, meowcaller.WithLogger(meowcallerLog()), meowcaller.WithOfferGate(g.allow))
	if err := caller.HookError(); err != nil {
		return fail(exitDoNotRestart, "A biblioteca de ligação não se encaixa nesta versão do WhatsApp: %v", err)
	}
	if dev.ID == nil {
		return fail(exitDoNotRestart, "Este aparelho ainda não está vinculado. Rode 'pair' primeiro.")
	}
	c := &calls{
		dir: opts.dir, maxCall: opts.maxCall, deadAfter: opts.deadAfter,
		gate: g, usage: usage, voice: greetingVoice{pcm: greeting},
	}
	caller.OnIncomingCall(c.incoming)
	fatal := make(chan int, 1)
	watchConnection(cli, fatal)

	// A missing network at start is retried by whatsmeow itself (InitialAutoReconnect).
	if err := cli.ConnectContext(ctx); err != nil {
		return fail(exitError, "Não consegui conectar ao WhatsApp: %v", err)
	}
	appLog.Info().Int("numeros_liberados", len(allowed)).Msg("Pronto para atender.")

	code := exitOK
	select {
	case <-signals:
		appLog.Info().Msg("Parando.")
	case code = <-fatal:
	}
	c.shutdown()
	cli.Disconnect()
	return code
}
