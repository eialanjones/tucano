package main

import (
	"context"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/purpshell/meowcaller"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types/events"
)

const (
	placeWait = 15 * time.Second
	// heardAfter: the person hears nothing said in the first moment after picking up.
	heardAfter = 800 * time.Millisecond
	// lingerAfterEnd keeps the connection up, so the hang-up leaves and late events are still logged.
	lingerAfterEnd = 3 * time.Second
)

type dialOptions struct {
	dir, to, greetingPath string
	ring, maxCall         time.Duration
	deadAfter             time.Duration
}

// silentVoice: dial plays the greeting itself, once the person has picked up.
type silentVoice struct{}

func (silentVoice) Start(*meowcaller.Player) {}
func (silentVoice) Heard([]float32)          {}
func (silentVoice) End()                     {}

type discard struct{}

func (discard) WriteFrame([]float32) error { return nil }
func (discard) Close() error               { return nil }

// dial places ONE call, waits for it to be picked up, plays the greeting and records the person.
func dial(opts dialOptions) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	greeting, err := readWAV(opts.greetingPath)
	if err != nil {
		return fail(exitDoNotRestart, "Não consegui usar a frase gravada: %v", err)
	}
	db, dev, err := openSession(ctx, opts.dir)
	if err != nil {
		return fail(exitError, "Não consegui abrir a sessão: %v", err)
	}
	defer db.Close()
	if dev.ID == nil {
		return fail(exitDoNotRestart, "Este aparelho ainda não está vinculado. Rode 'pair' primeiro.")
	}
	usage, err := loadUsage(opts.dir, time.Hour)
	if err != nil {
		return fail(exitDoNotRestart, "Não consegui ler a contagem de minutos (usage.json): %v", err)
	}

	cli := whatsmeow.NewClient(dev, whatsmeowLog())
	// Nobody who calls this number meanwhile is touched: no offer is engaged.
	caller := meowcaller.NewClient(cli, meowcaller.WithLogger(meowcallerLog()), meowcaller.WithOfferGate(func(meowcaller.Offer) bool { return false }))
	if err := caller.HookError(); err != nil {
		return fail(exitDoNotRestart, "A biblioteca de ligação não se encaixa nesta versão do WhatsApp: %v", err)
	}
	fatal := make(chan int, 1)
	watchConnection(cli, fatal)
	connected := make(chan struct{})
	var once sync.Once
	cli.AddEventHandler(func(evt any) {
		if _, ok := evt.(*events.Connected); ok {
			once.Do(func() { close(connected) })
		}
	})
	watchPeer(cli)
	if err := cli.ConnectContext(ctx); err != nil {
		return fail(exitError, "Não consegui conectar ao WhatsApp: %v", err)
	}
	defer cli.Disconnect()
	select {
	case <-connected:
	case code := <-fatal:
		return code
	case <-ctx.Done():
		return exitOK
	case <-time.After(30 * time.Second):
		return fail(exitError, "O WhatsApp não conectou a tempo.")
	}

	placing, cancel := context.WithTimeout(ctx, placeWait)
	call, err := caller.Call(placing, opts.to)
	cancel()
	if err != nil {
		return fail(exitError, "Não consegui ligar: %v", err)
	}
	rang := time.Now()
	since := func() float64 { return time.Since(rang).Seconds() }
	appLog.Info().Str("final", last4(opts.to)).Msg("Ligando.")

	accepted, ended := make(chan struct{}), make(chan string, 1)
	call.Receive(discard{}) // without a sink the library piles the sound up
	call.OnStateChange(func(p meowcaller.CallPhase) {
		appLog.Info().Int("fase", int(p)).Float64("segundos", since()).Msg("A ligação mudou de fase.")
	})
	call.OnEnd(func(why string) {
		appLog.Info().Str("fim", why).Float64("segundos", since()).Msg("A ligação acabou.")
		select {
		case ended <- why:
		default:
		}
	})
	call.OnPeerAccept(func() { close(accepted) }) // one-shot in the library

	hangUp := func(why string) int {
		appLog.Info().Float64("segundos", since()).Msg(why + " O celular tem que parar de tocar agora.")
		if err := call.Hangup(); err != nil {
			appLog.Warn().Err(err).Msg("Não consegui avisar o fim da ligação.")
		}
		time.Sleep(lingerAfterEnd)
		return exitOK
	}
	if call.State() == meowcaller.CallPhaseEnded {
		return fail(exitError, "A ligação acabou antes de tocar.")
	}
	select {
	case <-accepted:
		appLog.Info().Float64("segundos", since()).Msg("Atenderam.")
	case <-ended:
		time.Sleep(lingerAfterEnd)
		return fail(exitOK, "Não atenderam (veja o fim acima). O celular ainda está tocando? Isso importa.")
	case <-time.After(opts.ring):
		return hangUp("Ninguém atendeu.")
	case <-ctx.Done():
		return hangUp("Cancelado.")
	case code := <-fatal:
		return code
	}

	c := &calls{dir: opts.dir, maxCall: opts.maxCall, deadAfter: opts.deadAfter, usage: usage, voice: silentVoice{}}
	s := newSession(call, callerInfo{last4: last4(opts.to)}, opts.maxCall, false)
	c.active = s
	c.wg.Add(1)
	s.attach(c.voice)
	go c.run(s)
	time.AfterFunc(heardAfter, func() {
		player := meowcaller.NewPlayer()
		call.Subscribe(player)
		greetingVoice{pcm: greeting}.Start(player)
		appLog.Info().Float64("segundos", since()).Msg("Tocando a frase.")
	})
	select {
	case <-s.done:
	case <-ctx.Done():
	case <-fatal:
	}
	c.shutdown()
	time.Sleep(lingerAfterEnd)
	return exitOK
}

// watchPeer logs what each of the person's devices says of the call: a companion (device over 0) that
// rejects by itself ends the whole call in the library. Never the number.
func watchPeer(cli *whatsmeow.Client) {
	say := func(what string, device uint16) {
		appLog.Info().Str("aviso", what).Uint16("aparelho", device).Msg("O outro lado avisou.")
	}
	cli.AddEventHandler(func(evt any) {
		switch e := evt.(type) {
		case *events.CallPreAccept:
			say("tocando", e.From.Device)
		case *events.CallAccept:
			say("atendeu", e.From.Device)
		case *events.CallReject:
			say("recusou", e.From.Device)
		case *events.CallTerminate:
			say("encerrou: "+e.Reason, e.From.Device)
		}
	})
}
