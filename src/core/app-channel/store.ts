// What the app channel keeps in the workspace's database: who each contact is (a person of its own, flagged
// app_contact, which Db.people() leaves out of every list), which conversations are the app's, and each
// message the backend sent by its clientMessageId (a retry gets the same answer). Its tables are made here,
// idempotently, instead of in MIGRATIONS: a fork's entry there would shift upstream's numbering on a merge.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export interface AppContact {
  externalId: string // the Mentorfy profile id of whoever writes
  accountId: string // the account (mentor) it acts on
  name: string
  role: 'owner' | 'member'
  accountName: string
}

type Row = Record<string, unknown>
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v))

export class AppStore {
  private apps = new Set<string>() // the app's conversations, read on every core event

  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_contacts (
        person_id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        role TEXT NOT NULL,
        account_name TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        UNIQUE (external_id, account_id)
      );
      CREATE TABLE IF NOT EXISTS app_conversations (
        conversation_id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS app_conversations_by_person ON app_conversations (person_id);
      CREATE TABLE IF NOT EXISTS app_messages (
        person_id TEXT NOT NULL,
        client_message_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        context TEXT,
        attachments TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (person_id, client_message_id)
      );
    `)
    for (const r of db.prepare('SELECT conversation_id FROM app_conversations').all() as Row[]) this.apps.add(str(r['conversation_id']))
  }

  isApp(conversationId: string): boolean {
    return this.apps.has(conversationId)
  }

  // The contact's person, made the first time: a member that sees only the app's agent, with no key (it never
  // signs in), flagged so no list, picker or mention ever shows it. Their name and role follow what the backend says.
  contact(c: AppContact, agentId: string): string {
    const access = JSON.stringify({ mode: 'picked', sectors: [], agents: [agentId], channels: [] })
    const about = c.role === 'owner' ? `App · ${c.accountName}` : `App · ${c.accountName} (team member)`
    const found = this.db.prepare('SELECT person_id FROM app_contacts WHERE external_id = ? AND account_id = ?').get(c.externalId, c.accountId) as Row | undefined
    if (found) {
      const id = str(found['person_id'])
      this.db.prepare('UPDATE people SET name = ?, about = ?, access = ?, removed_at = NULL, app_contact = 1 WHERE id = ?').run(c.name, about, access, id)
      this.db.prepare('UPDATE app_contacts SET role = ?, account_name = ? WHERE person_id = ?').run(c.role, c.accountName, id)
      return id
    }
    const id = randomUUID()
    const now = Date.now()
    this.db.exec('BEGIN')
    try {
      this.db.prepare("INSERT INTO people (id, name, role, about, created_at, named, access, app_contact) VALUES (?, ?, 'member', ?, ?, 1, ?, 1)").run(id, c.name, about, now, access)
      this.db.prepare('INSERT INTO app_contacts (person_id, external_id, account_id, role, account_name, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, c.externalId, c.accountId, c.role, c.accountName, now)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return id
  }

  // Whose app conversation this is: its contact's person and their Mentorfy ids.
  owner(conversationId: string): { personId: string; externalId: string; accountId: string } | undefined {
    const r = this.db
      .prepare('SELECT c.person_id, k.external_id, k.account_id FROM app_conversations c JOIN app_contacts k ON k.person_id = c.person_id WHERE c.conversation_id = ?')
      .get(conversationId) as Row | undefined
    return r && { personId: str(r['person_id']), externalId: str(r['external_id']), accountId: str(r['account_id']) }
  }

  addConversation(conversationId: string, personId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO app_conversations (conversation_id, person_id, created_at) VALUES (?, ?, ?)').run(conversationId, personId, Date.now())
    this.apps.add(conversationId)
  }

  // What a message the backend already sent became (a retry of the same clientMessageId), and when it was accepted.
  sent(personId: string, clientMessageId: string): { conversationId: string; messageId: string; acceptedAt: number } | undefined {
    const r = this.db.prepare('SELECT conversation_id, message_id, created_at FROM app_messages WHERE person_id = ? AND client_message_id = ?').get(personId, clientMessageId) as Row | undefined
    return r && { conversationId: str(r['conversation_id']), messageId: str(r['message_id']), acceptedAt: Number(r['created_at']) }
  }

  // Kept for audit: the context block and the attachments the run got, which are no visible text of anyone's.
  recordSent(o: { personId: string; clientMessageId: string; conversationId: string; messageId: string; context: string; attachments: unknown[] }): void {
    this.db
      .prepare('INSERT OR IGNORE INTO app_messages (person_id, client_message_id, conversation_id, message_id, context, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(o.personId, o.clientMessageId, o.conversationId, o.messageId, o.context || null, o.attachments.length ? JSON.stringify(o.attachments) : null, Date.now())
  }
}
