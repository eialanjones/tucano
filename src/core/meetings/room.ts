// Who is in the meeting. A name is never proof of who someone is: it can be copied. It is a person of this Tucano
// only when an admin linked it, or when it is an admin's own (clients have accounts here too); two with the same name, or two that come to the same
// person, and neither gives orders.
import type { MeetName } from '../../shared/meetings'

const tokens = (s: string): string[] => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
const plain = (s: string): string => tokens(s).join(' ')

// The same name, or one that holds the whole of the other ("Ana Souza" and "Ana Maria Souza"). A first name alone
// is nobody in particular.
export function knownName(name: string, people: string[]): boolean {
  const said = tokens(name)
  if (!said.length) return false
  return people.some((p) => {
    const person = tokens(p)
    if (person.join(' ') === said.join(' ')) return true
    const [short, long] = said.length <= person.length ? [said, person] : [person, said]
    return short.length >= 2 && short.every((t) => long.includes(t))
  })
}

export const sameName = (a: string, b: string): boolean => plain(a) === plain(b)

// The person a name of the Meet is; '' somebody from outside, as an admin said; undefined: not known.
export function personOf(name: string, links: MeetName[], people: Named[]): string | undefined {
  const said = plain(name)
  if (!said) return undefined
  const link = links.find((l) => l.personId !== undefined && plain(l.name) === said)
  if (link) return !link.personId || people.some((p) => p.id === link.personId) ? link.personId : undefined
  // One person of that name, and an admin: anyone else's is linked first.
  const one = (found: Named[]): string | undefined => {
    const ids = new Set(found.map((p) => p.id))
    return ids.size === 1 && found.some((p) => p.admin) ? [...ids][0] : undefined
  }
  const exact = people.filter((p) => plain(p.name) === said)
  return exact.length ? one(exact) : one(people.filter((p) => knownName(name, [p.name])))
}

type Named = { id: string; name: string; admin: boolean }

export interface PresenceDeps {
  people(): Named[]
  links(): MeetName[]
  robot(name: string): boolean // the name our own robot goes by
}

export class Presence {
  private here = new Map<string, string>() // uuid -> name, without the robot
  private names = new Map<string, string>() // everyone who was ever seen
  private gone = new Set<string>()
  private twins = false // there were two of one, once

  constructor(private deps: PresenceDeps) {}

  get size(): number {
    return this.here.size
  }

  join(uuid: string, name: string): void {
    this.gone.delete(uuid)
    this.here.set(uuid, name)
    this.names.set(uuid, name)
    if (this.twin(uuid, name)) this.twins = true
  }

  // A caption of theirs. One that left isn't brought back by what arrives late.
  speaks(uuid: string, name: string): void {
    if (!this.gone.has(uuid)) this.join(uuid, name)
    else this.names.set(uuid, name)
  }

  leave(uuid: string): void {
    if (this.here.delete(uuid)) this.gone.add(uuid)
  }

  private person(name: string): string | undefined {
    return personOf(name, this.deps.links(), this.deps.people()) || undefined
  }

  private twin(uuid: string, name: string): boolean {
    const person = this.person(name)
    return [...this.here].some(([other, its]) => other !== uuid && (sameName(its, name) || (!!person && this.person(its) === person)))
  }

  // The history, after a restart. What was heard of somebody since then stands.
  restore(passages: { uuid: string; name: string; joined: boolean }[]): void {
    const live = new Set([...this.names.keys(), ...this.gone])
    for (const p of passages) {
      if (live.has(p.uuid)) continue
      if (p.joined) this.join(p.uuid, p.name)
      else this.leave(p.uuid)
    }
  }

  // Who spoke, by name, even if they left since.
  speaker(uuid: string): string | undefined {
    const name = this.names.get(uuid)
    return name === undefined || this.twin(uuid, name) ? undefined : this.person(name)
  }

  // Who may give an order: in the room now, and the only one of them. None while somebody goes by the robot's name,
  // whose words are not heard.
  member(uuid: string): string | undefined {
    if (!this.here.has(uuid) || [...this.here.values()].some((n) => this.deps.robot(n))) return undefined
    return this.speaker(uuid)
  }

  // Everyone in the room is of the team.
  team(): boolean {
    return this.here.size > 0 && [...this.here.keys()].every((uuid) => !!this.speaker(uuid))
  }

  // Whether anyone who isn't of the team was ever there.
  strangers(): boolean {
    return this.twins || [...this.names.values()].some((n) => !this.person(n))
  }
}
