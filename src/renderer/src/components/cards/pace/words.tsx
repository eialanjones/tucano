// The words and signs of the board's pace.
import type { ReactNode } from 'react'
import { DAY, type Change, type Doing, type Speed } from '../../../../../shared/board-hours'
import type { PaceNow } from './usePace'

export type Sign = Doing | 'stop' | 'paused'
export const DAYS = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']
export const NAMES: Record<Sign, string> = { fast: 'Acelerado', normal: 'Normal', off: 'Fora do horário', stop: 'Parado', paused: 'Tudo pausado' }

const BARS = <path d="M9 7v10M15 7v10" />
const SIGNS: Record<Sign, ReactNode> = {
  fast: <path d="m5 6.5 5.5 5.5L5 17.5M13 6.5l5.5 5.5-5.5 5.5" />,
  normal: <path d="m9 6.5 5.5 5.5L9 17.5" />,
  off: <path d="M19 14.2A7.5 7.5 0 0 1 9.8 5 7.5 7.5 0 1 0 19 14.2z" />,
  stop: BARS,
  paused: BARS
}
export const PaceSign = ({ of }: { of: Sign }): ReactNode => (
  <span className={`cq-ps is-${of}`} aria-hidden="true"><svg className="cq-i" viewBox="0 0 24 24">{SIGNS[of]}</svg></span>
)

export const clock = (m: number): string => `${String(Math.floor((m % DAY) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
export const clockIn = (at: number, tz: string): string => new Date(at).toLocaleTimeString('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' })
export const span = (m: number): string => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`)
export const nextWords = (s: Speed): string => (s.next === 0 ? 'A próxima tarefa sai em até 1 min.' : `A próxima tarefa sai ${span(s.next)} depois.`)

// "19:00", "amanhã, 08:00", "segunda, 08:00".
export const whenWords = (n: Change): string => (n.days === 0 ? clock(n.minute) : n.days === 1 ? `amanhã, ${clock(n.minute)}` : `${DAYS[n.day]!.toLowerCase()}, ${clock(n.minute)}`)

// The short line beside the pace, on the button.
export function shortLine(p: PaceNow): string {
  if (p.doing === 'paused') return ''
  if (p.hold) return p.hold.until === null ? 'até você mudar' : `até ${clockIn(p.hold.until, p.plan.tz)}`
  if (p.doing === 'stop') return ''
  if (p.plan.mode === 'always') return 'o dia todo'
  return p.next ? `${p.doing === 'off' ? 'volta' : 'até'} ${whenWords(p.next)}` : ''
}

export function longLine(p: PaceNow): string {
  if (p.doing === 'paused') return 'Ninguém recebe tarefa enquanto "Pausar tudo" estiver ligado.'
  if (p.hold?.until) return `Só por enquanto. Às ${clockIn(p.hold.until, p.plan.tz)} volta ao combinado.`
  if (p.doing === 'stop') return 'Ninguém recebe tarefa nova. Quem já começou termina.'
  if (p.hold) return 'Vale até você mudar. O horário fica esperando.'
  if (p.plan.mode === 'always') return 'Sem horário definido: o time pega tarefa a qualquer hora.'
  if (p.doing === 'off') return `Quem já começou termina. ${p.next ? `As tarefas voltam a sair ${p.next.days ? '' : 'às '}${whenWords(p.next)}.` : 'Nenhum horário foi marcado.'}`
  if (!p.next) return 'O horário cobre a semana inteira.'
  const at = `${p.next.days ? '' : 'Às '}${whenWords(p.next)}`
  return `${at[0]!.toUpperCase()}${at.slice(1)} ${p.next.pace === 'off' ? 'o expediente fecha.' : `muda para ${NAMES[p.next.pace]}.`}`
}
