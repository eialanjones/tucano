package main

// Only numbers on the allow list are ever engaged. An offer normally identifies the caller by a
// hidden id (@lid), so the phone comes from the mapping whatsmeow has stored, or, for a hidden id
// the store does not know, from the offer's own phone alternative when the offer names that same
// id as its creator. When no phone can be proven, the call is refused: never answered "in doubt".

import (
	"bufio"
	"context"
	"os"
	"strings"
	"sync"

	"github.com/purpshell/meowcaller"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

type callerInfo struct {
	last4 string
	video bool
}

type offerExtra struct {
	phoneAlt types.JID
	group    bool
}

type gate struct {
	cli       *whatsmeow.Client
	allowPath string

	mu       sync.Mutex
	extras   map[string]offerExtra
	admitted map[string]callerInfo
}

// newGate must run BEFORE meowcaller.NewClient: whatsmeow calls handlers in registration order,
// and the phone alternative of an offer has to be stored before the library asks the gate.
func newGate(cli *whatsmeow.Client, allowPath string) *gate {
	g := &gate{cli: cli, allowPath: allowPath, extras: map[string]offerExtra{}, admitted: map[string]callerInfo{}}
	cli.AddEventHandler(func(evt any) {
		if offer, ok := evt.(*events.CallOffer); ok {
			g.mu.Lock()
			g.extras[offer.CallID] = offerExtra{phoneAlt: offer.CallCreatorAlt, group: !offer.GroupJID.IsEmpty()}
			g.mu.Unlock()
		}
	})
	return g
}

// allow is meowcaller's offer gate. It runs on whatsmeow's event dispatch.
func (g *gate) allow(offer meowcaller.Offer) bool {
	g.mu.Lock()
	extra := g.extras[offer.CallID]
	delete(g.extras, offer.CallID)
	g.mu.Unlock()
	if offer.Group || extra.group {
		appLog.Info().Msg("Ligação recusada: é em grupo.")
		return false
	}
	phone, mismatch := g.callerPhone(offer, extra.phoneAlt)
	if mismatch {
		appLog.Warn().Msg("Ligação recusada: quem enviou não é quem criou a ligação.")
		return false
	}
	if phone == "" {
		appLog.Warn().Msg("Ligação recusada: não consegui descobrir o número de quem ligou. Mande uma mensagem ao chip e ligue de novo.")
		return false
	}
	listed, err := isListed(g.allowPath, phone)
	if err != nil {
		appLog.Error().Err(err).Msg("Ligação recusada: não consegui ler a lista de números liberados.")
		return false
	}
	if !listed {
		appLog.Info().Str("final", last4(phone)).Msg("Ligação recusada: o número não está na lista.")
		return false
	}
	g.mu.Lock()
	g.admitted[offer.CallID] = callerInfo{last4: last4(phone), video: offer.Video}
	g.mu.Unlock()
	return true
}

// take hands over what the gate learned about a call it let through.
func (g *gate) take(callID string) (callerInfo, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	info, ok := g.admitted[callID]
	delete(g.admitted, callID)
	return info, ok
}

// callerPhone returns the number of the person calling. phone is "" when no number can be proven;
// mismatch is true when the sender and the call creator resolve to different numbers.
// The offer's phone alternative stands in only where the store has no number: for the sender,
// when the sender is the same hidden id as the creator; for the creator, always.
func (g *gate) callerPhone(offer meowcaller.Offer, alt types.JID) (phone string, mismatch bool) {
	altPhone := ""
	if alt.Server == types.DefaultUserServer {
		altPhone = alt.User
	}
	from := g.phoneOf(offer.From)
	sameID := offer.From.User == offer.Creator.User && offer.From.Server == offer.Creator.Server
	if from == "" && offer.From.Server == types.HiddenUserServer && sameID {
		from = altPhone
	}
	if from == "" {
		return "", false
	}
	if offer.Creator.IsEmpty() {
		return from, false
	}
	creator := g.phoneOf(offer.Creator)
	if creator == "" {
		creator = altPhone
	}
	if creator == "" {
		return "", false
	}
	if canonicalPhone(creator) != canonicalPhone(from) {
		return "", true
	}
	return from, false
}

// phoneOf returns the phone number behind a WhatsApp id, or "" when the id has none on record.
func (g *gate) phoneOf(jid types.JID) string {
	switch jid.Server {
	case types.DefaultUserServer:
		return jid.User
	case types.HiddenUserServer:
		pn, err := g.cli.Store.LIDs.GetPNForLID(context.Background(), jid.ToNonAD())
		if err != nil {
			appLog.Warn().Err(err).Msg("Não consegui consultar o número de quem ligou.")
			return ""
		}
		return pn.User
	}
	return ""
}

// canonicalPhone drops the Brazilian mobile ninth digit, which WhatsApp ids often omit.
func canonicalPhone(digits string) string {
	if len(digits) == 13 && strings.HasPrefix(digits, "55") && digits[4] == '9' {
		return digits[:4] + digits[5:]
	}
	return digits
}

// readAllowList reads one phone per line; "#" starts a comment.
func readAllowList(path string) (map[string]bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	list := map[string]bool{}
	lines := bufio.NewScanner(f)
	for lines.Scan() {
		line, _, _ := strings.Cut(lines.Text(), "#")
		if digits := onlyDigits(line); digits != "" {
			list[canonicalPhone(digits)] = true
		}
	}
	return list, lines.Err()
}

func isListed(path, phone string) (bool, error) {
	list, err := readAllowList(path)
	if err != nil {
		return false, err
	}
	return list[canonicalPhone(phone)], nil
}
