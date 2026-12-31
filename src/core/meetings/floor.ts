// When the agent speaks in a meeting. Pure: captions and time come in, "open the voice" or "close it" come out.
//   listening -> called -> talking -> listening
// Meet's captions often have no punctuation, so the words decide. Spoken to (in doubt it stays quiet):
//   - the name opens the sentence (after "oi", "então", "obrigado"...) and a comma, an order, a question or a
//     request to "you" follows: "Clara anota isso", "Clara será que você consegue";
//   - the name closes a sentence that speaks to "you", asks "me ..." or gives an order: "o que você acha Clara";
//   - in the middle: after "queria saber"/"deixa eu perguntar", between commas, or before "você".
// Talked about: an article, a preposition, "que" or "is/was" right before it ("a Clara me mandou", "ficou clara");
// a story after it ("Clara mandou o arquivo", "Clara como eu disse"); a habit ("faz um resumo toda semana").
// A thank-you or goodbye with the name asks for nothing. The name alone waits for the rest of the sentence.
// With one person in the room, every sentence is for the agent.

export const TALK_WINDOW_MS = 25_000 // under the voice service's own wait on silence, 30 s
const BARE_WAIT_MS = 6_000 // the caption with the rest comes when the person pauses
const CALLED_MS = 20_000 // the voice never came

export type Address = 'called' | 'bare' | 'none'

const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// How a name sounds, for captions that spell it another way ("Klara", "Thiago"/"Tiago", "Luiz"/"Luis"). Never a
// near spelling: "claro" and "cara" are words, not Clara.
const sound = (s: string): string => plain(s).replace(/ph/g, 'f').replace(/h/g, '').replace(/k/g, 'c').replace(/y/g, 'i').replace(/w/g, 'v').replace(/z/g, 's').replace(/(.)\1+/g, '$1')

export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? ''

const words = (s: string): Set<string> => new Set(s.split(' '))
// With their accents: "é" and "tá" are "is", "e" and "ta" are not.
const BEFORE_A_MENTION = words('a o à ao as os da do de das dos com pra para pro na no pela pelo sobre sem que se é está tá estava estou ficou fica ficar foi era bem muito mais tão super minha meu nossa sua conhece forma maneira the with from to of about is was very')
const GREETING = words('oi olá ola ei ô ok okay então entao bom dia boa tarde noite hey hi hello so e aí ai agora também tambem por favor tá ta bem certo beleza mas olha ó and')
const THANKS = words('obrigado obrigada brigado brigada valeu tchau até ate mais logo muito pela ajuda thanks thank you so much bye goodbye')
const OPENERS = words('aqui aí então agora ó olha') // before the name in the middle of a long caption

const END = '(?![\\p{L}])'
const re = (source: string): RegExp => new RegExp(source, 'u')
const ORDERS = 'passa|passe|anota|anote|pesquisa|pesquise|procura|procure|busca|busque|resume|resuma|faz|faça|dá|dê|manda|mande|envia|envie|lembra|mostra|mostre|explica|explique|conta|conte|fala|fale|diz|diga|ajuda|ajude|vê|veja|olha|olhe|confere|confira|checa|cheque|verifica|verifique|lista|liste|calcula|calcule|cria|crie|escreve|escreva|marca|marque|agenda|agende|traduz|traduza|repete|repita|responde|responda|registra|registre|salva|salve|abre|abra|compara|compare|confirma|confirme|coloca|coloque|adiciona|adicione|avisa|avise|pega|pegue|tell|check|search|write|send|show|summarize|note'
const QUESTIONS = 'o que|o quê|qual|quais|quant[oa]s?|como|quando|onde|quem|por que|what|how|when|where|who|why'
const TO_YOU = 'você|voce|vc|consegue|conseguiria|pode|poderia|tem como|sabe (?:o que|qual|quando|como|onde|quanto|se|dizer|me)|tudo (?:bem|bom|certo)|(?:está|tá) (?:aí|ai|aqui|por aí|ouvindo|escutando|me ouvindo|me escutando)|can you|could you|do you|would you|will you|are you|please'
const FILLERS = re(`^(?:(?:bom dia|boa tarde|boa noite|por favor|por gentileza|será que|só um (?:minuto|minutinho|momento|instante|segundo)|rapidinho|então|agora|aí)${END}[\\s,]*)+`)
const REQUEST = re(`^(?:${ORDERS}|${QUESTIONS}|${TO_YOU}|me (?:${ORDERS}))${END}`)
// Sounds like a request and is a story about the agent.
const STORY = re(`^(?:como (?:eu|a gente|ele|ela)${END}|(?:quando|como) \\p{L}+(?:ou|iu)${END}(?![^?]*\\?)|faz (?:parte|tempo)|(?:diz|fala|conta) que|manda (?:bem|muito)|pode ser${END})`)
const HABIT = /(?<![\p{L}])(toda semana|todo dia|todo mês|toda vez|sempre)(?![\p{L}])/u
// Heard only as a question: "Clara acha que sim" tells, "Clara viu isso?" asks.
const IF_ASKED = re(`^(?:acha|viu|ouviu|quer|sabe|tem)${END}`)
const YOU = /(?<![\p{L}])(você|voce|vc|te|acha|pode|consegue|sabe|you|your)(?![\p{L}])/u
// What comes before the name asks for something: an order, or "me ...".
const ASKS = re(`^(?:${ORDERS}|me (?:${ORDERS}))${END}`)
// A request so plainly to someone that the name needs no comma nor opening: "... Clara o que você acha".
const STRONG = re(`^(?:o que (?:você|voce|vc)|me (?:${ORDERS})|(?:${ORDERS}) (?:isso|pra gente|aí))${END}`)
const FRAME = /(perguntar|saber|pedir|pergunta)( uma coisa)?$/u

const strong = (rest: string): boolean => {
  const said = rest.replace(FILLERS, '')
  return STRONG.test(said) && !STORY.test(said) && !HABIT.test(said)
}

const requests = (rest: string, question: boolean): boolean => {
  const said = rest.replace(FILLERS, '')
  if (STORY.test(said) || (!question && HABIT.test(said))) return false
  return REQUEST.test(said) || (question && IF_ASKED.test(said))
}

function inSentence(sentence: string, name: string): Address {
  const found = [...sentence.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ word: m[0].toLowerCase(), at: m.index, end: m.index + m[0].length }))
  const lower = sentence.toLowerCase()
  const question = /\?\s*$/.test(sentence)
  const pause = (from: number, to: number): boolean => /[,:;—–]| - /.test(sentence.slice(from, to))
  let bare = false
  for (const [i, t] of found.entries()) {
    if (sound(t.word) !== name) continue
    const prev = found[i - 1]
    const next = found[i + 1]
    const commaBefore = !!prev && pause(prev.end, t.at)
    const commaAfter = !!next && pause(t.end, next.at)
    const lead = found.slice(0, i).every((x) => GREETING.has(x.word) || THANKS.has(x.word))
    if (prev && !commaBefore && (BEFORE_A_MENTION.has(prev.word) || (!lead && prev.word === 'e'))) continue
    const others = found.filter((_, j) => j !== i).map((x) => x.word)
    if (others.length && others.every((w) => THANKS.has(w) || GREETING.has(w)) && others.some((w) => THANKS.has(w))) continue
    const before = found.slice(0, i).map((x) => x.word)
    if (!next) {
      const asked = before.slice(before.findIndex((w) => !GREETING.has(w))).join(' ')
      if (lead) bare = true
      else if (commaBefore || YOU.test(before.join(' ')) || ASKS.test(asked)) return 'called'
      continue
    }
    const rest = lower.slice(next.at)
    if (lead) {
      // After a thank-you the comma alone is no call: "Obrigado Clara, a reunião foi ótima".
      const thanked = before.some((w) => THANKS.has(w) && !GREETING.has(w))
      if ((commaAfter && !thanked) || requests(rest, question) || (question && YOU.test(rest))) return 'called'
    } else if ((commaBefore && commaAfter && YOU.test(lower)) || (requests(rest, question) && (commaBefore || OPENERS.has(prev!.word) || FRAME.test(before.join(' ')))) || /^(você|voce|vc)$/.test(next.word) || strong(rest)) return 'called'
  }
  return bare ? 'bare' : 'none'
}

// `question`: from the sentence that called the agent to the end of what was said.
export function addressed(text: string, agentName: string): { how: Address; question: string } {
  const name = sound(firstName(agentName))
  if (!name) return { how: 'none', question: '' }
  const sentences = text.trim().split(/(?<=[.?!…])\s+/)
  let bare = -1
  for (const [i, s] of sentences.entries()) {
    const how = inSentence(s, name)
    if (how === 'called') return { how, question: sentences.slice(i).join(' ') }
    if (how === 'bare') bare = i
  }
  return bare < 0 ? { how: 'none', question: '' } : { how: 'bare', question: sentences.slice(bare).join(' ') }
}

// For the safety net (session.ts): a sentence that may be waiting for an answer.
const ASKING = re(`(?<![\\p{L}])(?:${QUESTIONS})(?![\\p{L}])`)

export const asksSomething = (text: string): boolean => text.includes('?') || ASKING.test(text.toLowerCase())

// Three words or more that aren't only a thank-you or a goodbye.
export function saysSomething(text: string, agentName: string): boolean {
  const name = sound(firstName(agentName))
  const said = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => sound(w) !== name)
  return said.length >= 3 && !(said.every((w) => THANKS.has(w) || GREETING.has(w)) && said.some((w) => THANKS.has(w)))
}

export interface Floor {
  mode: 'listening' | 'called' | 'talking'
  last: number // the last exchange with the agent
  since: number // of `called`
  waiting?: { by: string; key: string; text: string; at: number; until: number } // the name alone was said
  used: string[] // captions that already called it: the same one grows and comes again
}

export const newFloor = (): Floor => ({ mode: 'listening', last: 0, since: 0, used: [] })

export type FloorEvent =
  | { type: 'line'; key: string; by: string; text: string; agentName: string; alone: boolean; at: number; now: number } // at: when it began to be said
  | { type: 'settled'; key: string; now: number } // the caption came again as it was: the person paused
  | { type: 'ready' | 'exchange' | 'gone'; now: number }
  | { type: 'tick'; now: number; busy: boolean } // busy: the agent is speaking or looking something up

export interface Step {
  floor: Floor
  open?: { by: string; key: string; question: string; named: boolean } // named: its name called, not being alone
  close?: true
}

function open(floor: Floor, now: number, by: string, key: string, question: string, named = false): Step {
  return { floor: { mode: 'called', last: now, since: now, used: [...floor.used, key].slice(-200) }, open: { by, key, question, named } }
}

export function step(floor: Floor, e: FloorEvent): Step {
  if (e.type === 'line') {
    const said = addressed(e.text, e.agentName)
    const forIt = e.alone || said.how !== 'none'
    if (floor.mode !== 'listening') return { floor: floor.mode === 'talking' && forIt ? { ...floor, last: e.now } : floor }
    if (floor.used.includes(e.key)) return { floor }
    const w = floor.waiting
    if (w && w.by === e.by) {
      if (w.key !== e.key && e.at < w.at) return { floor } // an earlier sentence, coming late
      if (w.key !== e.key) return open(floor, e.now, e.by, e.key, `${w.text} ${e.text}`)
      // The same caption, grown: judged as a whole ("Clara" may become "Clara mandou o arquivo").
      if (said.how === 'called') return open(floor, e.now, e.by, e.key, said.question, !e.alone)
      if (e.alone) return open(floor, e.now, e.by, e.key, e.text)
      return { floor: { ...floor, waiting: said.how === 'bare' ? { ...w, until: e.now + BARE_WAIT_MS } : undefined } }
    }
    if (e.alone) return /\p{L}/u.test(e.text) ? open(floor, e.now, e.by, e.key, e.text) : { floor }
    if (said.how === 'called') return open(floor, e.now, e.by, e.key, said.question, true)
    if (said.how === 'bare') return { floor: { ...floor, waiting: { by: e.by, key: e.key, text: said.question, at: e.at, until: e.now + BARE_WAIT_MS } } }
    return { floor }
  }
  if (e.type === 'ready') return { floor: { ...floor, mode: 'talking', last: e.now, waiting: undefined } }
  if (e.type === 'exchange') return { floor: { ...floor, last: e.now } }
  if (e.type === 'gone') return { floor: { ...floor, mode: 'listening', waiting: undefined } }
  const w = floor.waiting
  if (e.type === 'settled') return floor.mode === 'listening' && w?.key === e.key ? open(floor, e.now, w.by, w.key, w.text, true) : { floor }
  if (e.type !== 'tick') return { floor }
  if (floor.mode === 'listening' && w && e.now >= w.until) return open(floor, e.now, w.by, w.key, w.text, true)
  if (floor.mode === 'called' && e.now - floor.since >= CALLED_MS) return { floor: { ...floor, mode: 'listening' }, close: true }
  if (floor.mode === 'talking') {
    if (e.busy) return { floor: { ...floor, last: e.now } }
    if (e.now - floor.last >= TALK_WINDOW_MS) return { floor: { ...floor, mode: 'listening' }, close: true }
  }
  return { floor }
}
