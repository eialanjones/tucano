package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

const deviceName = "Teste de ligação"

// openSession opens (or creates) DIR/session.db and returns its device.
func openSession(ctx context.Context, dir string) (*sqlstore.Container, *store.Device, error) {
	abs, err := filepath.Abs(filepath.Join(dir, "session.db"))
	if err != nil {
		return nil, nil, err
	}
	if strings.ContainsAny(abs, "?#") {
		return nil, nil, errors.New("o caminho da pasta não pode ter ? nem #")
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o700); err != nil {
		return nil, nil, err
	}
	f, err := os.OpenFile(abs, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, nil, err
	}
	_ = f.Close()
	if err := os.Chmod(abs, 0o600); err != nil {
		return nil, nil, err
	}
	name := deviceName
	store.DeviceProps.Os = &name
	dsn := abs + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
	db, err := sqlstore.New(ctx, "sqlite", dsn, nil)
	if err != nil {
		return nil, nil, err
	}
	dev, err := db.GetFirstDevice(ctx)
	if err != nil {
		_ = db.Close()
		return nil, nil, err
	}
	return db, dev, nil
}

// watchConnection reports the events that end this program. fatal receives the exit code.
// Plain network drops are not here: whatsmeow reconnects by itself.
func watchConnection(cli *whatsmeow.Client, fatal chan<- int) {
	end := func(code int, message string) {
		appLog.Error().Msg(message)
		select {
		case fatal <- code:
		default:
		}
	}
	cli.AddEventHandler(func(evt any) {
		switch e := evt.(type) {
		case *events.Connected:
			appLog.Info().Msg("Conectado ao WhatsApp.")
			// Like the main app: "unavailable", so the phone keeps its own notifications.
			// It fails harmlessly while the account name has not synced yet.
			if cli.Store.PushName != "" {
				go func() { _ = cli.SendPresence(context.Background(), types.PresenceUnavailable) }()
			}
		case *events.Disconnected:
			appLog.Warn().Msg("A conexão caiu. Reconectando sozinho.")
		case *events.LoggedOut:
			end(exitDoNotRestart, "O WhatsApp desvinculou este aparelho. Vincule de novo com 'pair'.")
		case *events.StreamReplaced:
			end(exitDoNotRestart, "Outro programa abriu esta mesma sessão. Parando.")
		case *events.TemporaryBan:
			end(exitDoNotRestart, fmt.Sprintf("O WhatsApp bloqueou o número por um tempo (%s). Parando.", e.Expire))
		case *events.ClientOutdated:
			end(exitDoNotRestart, "O WhatsApp diz que esta versão é antiga demais. Parando.")
		case *events.ConnectFailure:
			end(exitError, "O WhatsApp recusou a conexão: "+e.Reason.String())
		case *events.CATRefreshError:
			end(exitError, "Não consegui renovar o acesso ao WhatsApp.")
		}
	})
}

func onlyDigits(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, s)
}
