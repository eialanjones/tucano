// What an agent can do about meetings. The rules are in the descriptions, not in any agent's instructions.
import { L } from '../../shared/lang'
import type { ToolDef } from '../gateway'

export const ENTRAR_NA_REUNIAO: ToolDef = {
  name: 'entrar_na_reuniao',
  get description() {
    return L('core.meetings.toolDef.enter')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        link: { type: 'string', description: L('core.meetings.toolDef.link') },
        objetivo: { type: 'string', maxLength: 2_000, description: L('core.meetings.toolDef.objective') },
        so_equipe: { type: 'boolean', description: L('core.meetings.toolDef.teamOnly') }
      },
      required: ['link']
    }
  }
}

export const SAIR_DA_REUNIAO: ToolDef = {
  name: 'sair_da_reuniao',
  get description() {
    return L('core.meetings.toolDef.leave')
  },
  get inputSchema() {
    return { type: 'object' as const, properties: {} }
  }
}

export const MEET_TOOLS = [ENTRAR_NA_REUNIAO, SAIR_DA_REUNIAO]
export const MEET_TOOL_NAMES = new Set(MEET_TOOLS.map((t) => t.name))

// Only a Meet's own address, without what comes after it.
export function meetLink(raw: unknown): string | undefined {
  const found = typeof raw === 'string' ? /^(?:https:\/\/)?meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?(?:[?#]\S*)?$/i.exec(raw.trim()) : null
  return found ? `https://meet.google.com/${found[1]!.toLowerCase()}` : undefined
}
