package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	qrcode "github.com/skip2/go-qrcode"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types/events"
)

const firstSyncWait = 30 * time.Second

// pair links the number as a companion device, by QR code or by pairing code.
func pair(dir, phone string) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, dev, err := openSession(ctx, dir)
	if err != nil {
		return fail(exitError, "Não consegui abrir a sessão: %v", err)
	}
	defer db.Close()
	if dev.ID != nil {
		fmt.Printf("Este aparelho já está vinculado (número final %s). Use 'run'.\n", last4(dev.ID.User))
		return exitOK
	}

	cli := whatsmeow.NewClient(dev, whatsmeowLog())
	defer cli.Disconnect()
	fatal := make(chan int, 1)
	watchConnection(cli, fatal)
	connected := make(chan struct{}, 1)
	cli.AddEventHandler(func(evt any) {
		if _, ok := evt.(*events.Connected); ok {
			select {
			case connected <- struct{}{}:
			default:
			}
		}
	})
	codes, err := cli.GetQRChannel(ctx)
	if err != nil {
		return fail(exitError, "Não consegui começar a vinculação: %v", err)
	}
	if err := cli.ConnectContext(ctx); err != nil {
		return fail(exitError, "Não consegui falar com o WhatsApp: %v", err)
	}

	asked := false
	for {
		select {
		case <-ctx.Done():
			return fail(exitError, "Vinculação cancelada.")
		case code := <-fatal:
			return code
		case <-connected:
			fmt.Println("pronto")
			fmt.Println("Aguarde uns 30 segundos enquanto o WhatsApp sincroniza...")
			select {
			case <-time.After(firstSyncWait):
			case <-ctx.Done():
			case code := <-fatal:
				return code
			}
			return exitOK
		case item, ok := <-codes:
			if !ok {
				codes = nil // "connected" follows a successful pairing
				continue
			}
			switch item.Event {
			case whatsmeow.QRChannelEventCode:
				if phone == "" {
					showQR(item.Code)
					continue
				}
				if asked {
					continue
				}
				asked = true
				pairingCode, err := cli.PairPhone(ctx, phone, true, whatsmeow.PairClientChrome, "Chrome (Linux)")
				if err != nil {
					return fail(exitError, "Não consegui pedir o código: %v", err)
				}
				fmt.Printf("\nNo celular do chip: WhatsApp > Aparelhos conectados > Conectar aparelho >\n\"Conectar com número de telefone\" e digite:\n\n    %s\n\n", pairingCode)
			case whatsmeow.QRChannelSuccess.Event:
				fmt.Println("Código aceito. Terminando...")
			case whatsmeow.QRChannelTimeout.Event:
				return fail(exitError, "O tempo acabou sem ninguém ler o código. Rode o comando de novo.")
			case whatsmeow.QRChannelClientOutdated.Event:
				return fail(exitDoNotRestart, "O WhatsApp diz que esta versão é antiga demais.")
			case whatsmeow.QRChannelEventPasskeyRequest, whatsmeow.QRChannelEventPasskeyResponse:
				appLog.Warn().Msg("O WhatsApp pediu vinculação por chave de acesso, que este programa não faz.")
			case whatsmeow.QRChannelEventError:
				return fail(exitError, "A vinculação falhou: %v", item.Error)
			default:
				return fail(exitError, "A vinculação falhou (%s).", item.Event)
			}
		}
	}
}

func showQR(code string) {
	qr, err := qrcode.New(code, qrcode.Low)
	if err != nil {
		appLog.Error().Err(err).Msg("Não consegui desenhar o QR code.")
		return
	}
	fmt.Print("\033[2J\033[H") // clear the screen: only the current code is valid
	fmt.Println("No celular do chip: WhatsApp > Aparelhos conectados > Conectar aparelho.")
	fmt.Println(qr.ToSmallString(false))
}
