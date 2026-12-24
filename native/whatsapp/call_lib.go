package main

// Where the call library (meowcaller) meets this program: putting it on a new WhatsApp client,
// keeping a panic in it from taking messaging down, and keeping ids out of what it logs. It reaches
// unexported parts of whatsmeow, so a whatsmeow update can break it: then messages go on without calls.
//
// Never add meowcaller.WithDiagnostics: it writes keys and audio to disk.

import (
	"errors"
	"reflect"
	"regexp"
	"runtime/debug"
	"strings"
	"unsafe"

	"github.com/purpshell/meowcaller"
	"github.com/purpshell/meowcaller/mlow"
	"github.com/rs/zerolog"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store/sqlstore"
	waLog "go.mau.fi/whatsmeow/util/log"
)

const callsUnavailable = "this version cannot take calls"

// Numbers that are phones or lead to one: whole ids with their server, and long runs of digits.
var personIDs = regexp.MustCompile(`[0-9][0-9.:_-]*@[a-z.]+|[0-9]{6,}`)

func redact(s string) string { return personIDs.ReplaceAllString(s, "…") }

type libraryWriter struct{ log waLog.Logger }

func (w libraryWriter) Write(p []byte) (int, error) {
	w.log.Warnf("%s", redact(strings.TrimSpace(string(p))))
	return len(p), nil
}

// newCallClient puts the library on a client that is not connected yet. gate nil: no offer is engaged.
func newCallClient(cli *whatsmeow.Client, gate func(meowcaller.Offer) bool, log waLog.Logger) (c *meowcaller.Client, err error) {
	defer func() {
		if r := recover(); r != nil {
			log.Errorf("panic while preparing calls: %v\n%s", r, debug.Stack())
			c, err = nil, errors.New(callsUnavailable)
		}
	}()
	if gate == nil {
		gate = func(meowcaller.Offer) bool { return false }
	}
	// The codec builds these tables on first use without a lock, and two calls may start together:
	// built here, before any call (probeCalls comes through at startup).
	mlow.LoadCcTables()
	logger := zerolog.New(libraryWriter{log.Sub("meowcaller")}).Level(zerolog.WarnLevel)
	c = meowcaller.NewClient(cli, meowcaller.WithLogger(logger), meowcaller.WithOfferGate(gate))
	if err := c.HookError(); err != nil {
		log.Warnf("calls are off: %s", redact(err.Error()))
		return nil, errors.New(callsUnavailable)
	}
	guardNodeHandlers(cli, log)
	return c, nil
}

// probeCalls says whether the library fits this build of whatsmeow, on a client that never connects.
func probeCalls(db *sqlstore.Container, log waLog.Logger) error {
	_, err := newCallClient(whatsmeow.NewClient(db.NewDevice(), waLog.Noop), nil, log)
	return err
}

// guardNodeHandlers: the library replaces whatsmeow's "call" and "ack" node handlers, and whatsmeow
// runs those in a goroutine with no recover. The library's own goroutines stay out of reach.
func guardNodeHandlers(cli *whatsmeow.Client, log waLog.Logger) {
	defer func() {
		if r := recover(); r != nil {
			log.Errorf("could not guard the call handlers: %v", r)
		}
	}()
	field := reflect.ValueOf(cli).Elem().FieldByName("nodeHandlers")
	handlers := reflect.NewAt(field.Type(), unsafe.Pointer(field.UnsafeAddr())).Elem()
	for _, tag := range []string{"call", "ack"} {
		key := reflect.ValueOf(tag)
		current := handlers.MapIndex(key)
		if !current.IsValid() || current.IsNil() {
			continue
		}
		inner := reflect.ValueOf(current.Interface())
		handlers.SetMapIndex(key, reflect.MakeFunc(field.Type().Elem(), func(args []reflect.Value) []reflect.Value {
			defer func() {
				if r := recover(); r != nil {
					log.Errorf("panic in the %q handler: %s\n%s", tag, redact(toText(r)), debug.Stack())
				}
			}()
			inner.Call(args)
			return nil
		}))
	}
}

func toText(r any) string {
	if err, ok := r.(error); ok {
		return err.Error()
	}
	if s, ok := r.(string); ok {
		return s
	}
	return reflect.TypeOf(r).String()
}
