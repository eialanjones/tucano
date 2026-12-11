// The groups a linked number is in, for the access picker: an admin can give an agent a group before any
// message from it has arrived. The phone is asked at most once a minute per number; a failure is ignored
// (the picker simply shows what is already known).
import type { Runtime } from './agent'
import type { WhatsAppStore } from './store'

const GROUPS_EVERY_MS = 60_000

export async function syncGroups(r: Runtime, store: WhatsAppStore, numberId: string): Promise<void> {
  if (!r.driver || r.view.status !== 'connected') return
  const now = Date.now()
  if (r.groupsAt !== undefined && now - r.groupsAt < GROUPS_EVERY_MS) return
  r.groupsAt = now
  try {
    for (const g of await r.driver.groups()) {
      if (g.chat && g.name?.trim()) store.upsertChat(numberId, { id: g.chat, name: g.name })
    }
  } catch {
    // not connected, or the phone is slow: the groups known so far are enough
  }
}
