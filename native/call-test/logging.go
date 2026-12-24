package main

// Both the WhatsApp library and the call library write identifiers that are phone numbers or lead to
// them, so every log line goes through a writer that keeps only the last 4 digits of long numbers.

import (
	"io"
	stdlog "log"
	"os"
	"regexp"
	"time"

	"github.com/rs/zerolog"
	waLog "go.mau.fi/whatsmeow/util/log"
)

var longNumber = regexp.MustCompile(`\d{7,}`)

type redactingWriter struct{ w io.Writer }

func (r redactingWriter) Write(p []byte) (int, error) {
	clean := longNumber.ReplaceAllFunc(p, func(n []byte) []byte {
		return append([]byte("…"), n[len(n)-4:]...)
	})
	if _, err := r.w.Write(clean); err != nil {
		return 0, err
	}
	return len(p), nil
}

var logOutput io.Writer = redactingWriter{os.Stderr}

func redirectStandardLog() { stdlog.SetOutput(logOutput) }

func newZerolog() zerolog.Logger {
	console := zerolog.ConsoleWriter{Out: logOutput, NoColor: true, TimeFormat: time.TimeOnly}
	return zerolog.New(console).With().Timestamp().Logger()
}

// appLog is the program's own log.
var appLog = newZerolog()

// whatsmeowLog is fixed at warn: its debug level can carry message contents.
func whatsmeowLog() waLog.Logger {
	return waLog.Zerolog(newZerolog().Level(zerolog.WarnLevel))
}

func meowcallerLog() zerolog.Logger {
	return newZerolog().Level(zerolog.InfoLevel).With().Str("lib", "meowcaller").Logger()
}

// last4 is the only form in which a phone number is written anywhere.
func last4(phone string) string {
	if len(phone) <= 4 {
		return phone
	}
	return phone[len(phone)-4:]
}
