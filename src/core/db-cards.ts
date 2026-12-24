// The board's cards in the database (src/core/cards.ts): the cards, the documents hung on them, their notes and the
// indicators' targets. Rows in, rows out: who may read or change what is checked by the caller.
import type { DatabaseSync } from 'node:sqlite'
import type { BoardTarget, Card, CardNote, DocPlace, Metric, Priority } from '../shared/cards'

export const DONE_KEEP_MS = 30 * 86_400_000 // a done task stays on the board this long

// Which tasks the board still reads (nothing is deleted): all but the ones done long ago with no epic, whose dates draw
// no burndown. `?` is the oldest done_at still read.
const SHOWN = "(t.state IS NULL OR t.state <> 'done' OR t.done_at IS NULL OR t.done_at >= ? OR t.epic_id IS NOT NULL)"

// One person's tasks as the board reads them (parameters: owner, oldest done_at, owner). The old done ones on a card
// still in progress come too: they are its history.
export const BOARD_TASKS_SQL = `SELECT t.* FROM tasks t WHERE t.owner = ? AND (${SHOWN} OR t.card_id IN (
    SELECT c.id FROM cards c JOIN tasks o ON o.card_id = c.id AND o.owner = c.owner
    WHERE c.owner = ? AND c.archived_at IS NULL AND (o.state IS NULL OR o.state <> 'done')))
  ORDER BY t.position, t.created_at`

// A document or a link as kept: the place it hangs on, and either the document's id or the link.
export type DocRow = DocPlace & { id: string; docId?: string; url?: string; name?: string; by: string; at: number }

type Row = Record<string, unknown>
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

const toCard = (r: Row): Card => ({
  id: String(r['id']),
  owner: String(r['owner']),
  ...(r['epic_id'] ? { epicId: String(r['epic_id']) } : {}),
  title: String(r['title']),
  ...(r['description'] ? { description: String(r['description']) } : {}),
  ...(r['draft'] ? { draft: true as const } : {}),
  ...(r['priority'] != null ? { priority: Number(r['priority']) as Priority } : {}),
  position: Number(r['position']),
  createdAt: Number(r['created_at']),
  ...(r['created_by'] ? { createdBy: String(r['created_by']) } : {}),
  ...(r['archived_at'] ? { archivedAt: Number(r['archived_at']) } : {})
})

const toDocRow = (r: Row): DocRow => ({
  ...((r['card_id'] ? { cardId: String(r['card_id']) } : r['task_id'] ? { taskId: String(r['task_id']) } : { epicId: String(r['epic_id']) }) as DocPlace),
  id: String(r['id']),
  ...(text(r['doc_id']) ? { docId: text(r['doc_id'])! } : {}),
  ...(text(r['url']) ? { url: text(r['url'])! } : {}),
  ...(text(r['name']) ? { name: text(r['name'])! } : {}),
  by: String(r['added_by']),
  at: Number(r['added_at'])
})

const toNote = (r: Row): CardNote => ({
  id: String(r['id']),
  cardId: String(r['card_id']),
  at: Number(r['at']),
  by: String(r['by']),
  text: String(r['text']),
  // Asked of an agent: the thread that holds the answers is read off its message; with the message gone it is a plain note.
  ...(text(r['asked']) ? { agentId: String(r['agent_id']), messageId: text(r['asked'])!, threadId: text(r['asked_in']) ?? text(r['asked'])! } : {})
})
const NOTES = 'SELECT n.*, m.id AS asked, m.thread_id AS asked_in FROM card_notes n LEFT JOIN messages m ON m.id = n.message_id'

export function cardStore(db: DatabaseSync, now = Date.now()) {
  return {
    // The ones on the board: not archived, and not one whose every task was done long ago.
    cards(owner: string): Card[] {
      const rows = db
        .prepare(
          `SELECT c.* FROM cards c WHERE c.owner = ? AND c.archived_at IS NULL AND (
             NOT EXISTS (SELECT 1 FROM tasks t WHERE t.card_id = c.id AND t.owner = c.owner)
             OR EXISTS (SELECT 1 FROM tasks t WHERE t.card_id = c.id AND t.owner = c.owner AND ${SHOWN}))
           ORDER BY c.position`
        )
        .all(owner, now - DONE_KEEP_MS) as Row[]
      return rows.map(toCard)
    },
    // The ones whose last open task was done in this stretch of time, with where that last one was worked on. A card
    // closed only as repeated work finished nothing.
    finished(from: number, to: number): { id: string; owner: string; title: string; steps: number; doneAt: number; conversationId?: string; threadId?: string }[] {
      const rows = db
        .prepare(
          `SELECT c.id, c.owner, c.title, count(*) AS steps, max(t.done_at) AS done_at, t.conversation_id, t.work_message_id
             FROM cards c JOIN tasks t ON t.card_id = c.id AND t.owner = c.owner
            WHERE c.archived_at IS NULL
              AND c.id IN (SELECT card_id FROM tasks WHERE done_at >= ?)
            GROUP BY c.id
           HAVING sum(t.state IS NULL OR t.state <> 'done') = 0 AND sum(t.closed_as IS NULL) > 0 AND max(t.done_at) BETWEEN ? AND ?`
        )
        .all(from, from, to) as Row[]
      return rows.map((r) => ({
        id: String(r['id']),
        owner: String(r['owner']),
        title: String(r['title']),
        steps: Number(r['steps']),
        doneAt: Number(r['done_at']),
        ...(text(r['conversation_id']) ? { conversationId: text(r['conversation_id'])! } : {}),
        ...(text(r['work_message_id']) ? { threadId: text(r['work_message_id'])! } : {})
      }))
    },
    card(id: string): Card | undefined {
      const r = db.prepare('SELECT * FROM cards WHERE id = ?').get(id) as Row | undefined
      return r && toCard(r)
    },
    saveCard(c: Card): void {
      db.prepare(
        `INSERT INTO cards (id, owner, epic_id, title, description, draft, priority, position, created_at, created_by, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET epic_id = excluded.epic_id, title = excluded.title, description = excluded.description, draft = excluded.draft, priority = excluded.priority, position = excluded.position, archived_at = excluded.archived_at`
      ).run(c.id, c.owner, c.epicId ?? null, c.title, c.description ?? null, c.draft ? 1 : null, c.priority ?? null, c.position, c.createdAt, c.createdBy ?? null, c.archivedAt ?? null)
    },

    // Every document and link on this person's cards, tasks and projects.
    docRows(owner: string): DocRow[] {
      const rows = db
        .prepare(
          `SELECT d.* FROM card_docs d WHERE d.card_id IN (SELECT id FROM cards WHERE owner = ? AND archived_at IS NULL)
             OR d.task_id IN (SELECT id FROM tasks WHERE owner = ?) OR d.epic_id IN (SELECT id FROM epics WHERE owner = ?)
           ORDER BY d.added_at`
        )
        .all(owner, owner, owner) as Row[]
      return rows.map(toDocRow)
    },
    // What hangs on these places.
    docRowsOn(places: DocPlace[]): DocRow[] {
      return places.flatMap((p) => {
        const [column, id] = 'cardId' in p ? ['card_id', p.cardId] : 'taskId' in p ? ['task_id', p.taskId] : ['epic_id', p.epicId]
        return (db.prepare(`SELECT * FROM card_docs WHERE ${column} = ? ORDER BY added_at`).all(id) as Row[]).map(toDocRow)
      })
    },
    docRow(id: string): DocRow | undefined {
      const r = db.prepare('SELECT * FROM card_docs WHERE id = ?').get(id) as Row | undefined
      return r && toDocRow(r)
    },
    addDoc(d: DocRow): void {
      db.prepare('INSERT INTO card_docs (id, card_id, task_id, epic_id, doc_id, url, name, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        d.id, 'cardId' in d ? d.cardId : null, 'taskId' in d ? d.taskId : null, 'epicId' in d ? d.epicId : null, d.docId ?? null, d.url ?? null, d.name ?? null, d.by, d.at
      )
    },
    removeDoc(id: string): void {
      db.prepare('DELETE FROM card_docs WHERE id = ?').run(id)
    },

    notes(owner: string): CardNote[] {
      return (db.prepare(`${NOTES} JOIN cards c ON c.id = n.card_id WHERE c.owner = ? AND c.archived_at IS NULL ORDER BY n.at`).all(owner) as Row[]).map(toNote)
    },
    note(id: string): CardNote | undefined {
      const r = db.prepare(`${NOTES} WHERE n.id = ?`).get(id) as Row | undefined
      return r && toNote(r)
    },
    addNote(n: CardNote): void {
      db.prepare('INSERT INTO card_notes (id, card_id, at, by, text, agent_id, message_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(n.id, n.cardId, n.at, n.by, n.text, n.agentId ?? null, n.messageId ?? null)
    },
    removeNote(id: string): void {
      db.prepare('DELETE FROM card_notes WHERE id = ?').run(id)
    },

    // A card's documents and conversation go with another one.
    moveContents(from: string, into: string): void {
      db.prepare('UPDATE card_docs SET card_id = ? WHERE card_id = ?').run(into, from)
      db.prepare('UPDATE card_notes SET card_id = ? WHERE card_id = ?').run(into, from)
    },

    targets(owner: string): BoardTarget[] {
      return (db.prepare('SELECT * FROM board_targets WHERE owner = ?').all(owner) as Row[]).map((r) => ({
        metric: String(r['metric']) as Metric,
        ...(r['agent_id'] ? { agentId: String(r['agent_id']) } : {}),
        value: Number(r['value'])
      }))
    },
    // null takes the target away. agent_id '' is the whole team's.
    setTarget(owner: string, agentId: string, metric: Metric, value: number | null): void {
      if (value === null) db.prepare('DELETE FROM board_targets WHERE owner = ? AND agent_id = ? AND metric = ?').run(owner, agentId, metric)
      else db.prepare('INSERT OR REPLACE INTO board_targets (owner, agent_id, metric, value) VALUES (?, ?, ?, ?)').run(owner, agentId, metric, value)
    },

    // ---------- what goes with what is removed (call before the rows the subqueries read are gone) ----------
    // Only when a person removes a task: a tidy-up that takes it out can be undone, and its documents come back with it.
    dropTask(taskId: string): void {
      db.prepare('DELETE FROM card_docs WHERE task_id = ?').run(taskId)
    },
    // Projects removed: their documents go, their cards stay with no project. `where` picks them in `epics`.
    dropEpics(where: 'id' | 'goal_id', value: string): void {
      const epics = `(SELECT id FROM epics WHERE ${where} = ?)`
      db.prepare(`DELETE FROM card_docs WHERE epic_id IN ${epics}`).run(value)
      db.prepare(`UPDATE cards SET epic_id = NULL WHERE epic_id IN ${epics}`).run(value)
    },
    // A person leaves: their board goes.
    dropOwner(owner: string): void {
      db.prepare('DELETE FROM card_docs WHERE card_id IN (SELECT id FROM cards WHERE owner = ?) OR task_id IN (SELECT id FROM tasks WHERE owner = ?) OR epic_id IN (SELECT id FROM epics WHERE owner = ?)').run(owner, owner, owner)
      db.prepare('DELETE FROM card_notes WHERE card_id IN (SELECT id FROM cards WHERE owner = ?)').run(owner)
      db.prepare('DELETE FROM card_drafts WHERE owner = ?').run(owner) // its files go with the next sweep
      db.prepare('DELETE FROM cards WHERE owner = ?').run(owner)
      db.prepare('DELETE FROM board_targets WHERE owner = ?').run(owner)
    }
  }
}
