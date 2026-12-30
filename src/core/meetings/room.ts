// Who is in the meeting. A name is never proof of who someone is: it can only take access away. One that isn't a
// person of this Tucano makes the room one "with guests" for the rest of the meeting.
const tokens = (s: string): string[] => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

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

export const sameName = (a: string, b: string): boolean => tokens(a).join(' ') === tokens(b).join(' ')
