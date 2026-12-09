// How an approval is told to a person: what kind of ask it is (which decides how it may be answered) and a title
// they read without knowing what a connector or a tool is. Used by the notices (runs.ts, attention-items.ts).
import { L } from '../shared/lang'
import { ACCESS_REQUEST, LIGAR_CONTA, type Approval } from '../shared/types'
import { toolLabel } from '../shared/errors'
import { COFRE } from '../shared/vault'
import { NODE_BASH } from './node-server'

const BASH_TOOLS = new Set(['bash', NODE_BASH])

export function approvalKind(a: Pick<Approval, 'connectorId' | 'tool' | 'highRisk'>): 'normal' | 'risk' | 'paste' | 'account' {
  if (a.connectorId === COFRE) return 'paste'
  if (a.tool === LIGAR_CONTA) return 'account'
  return a.highRisk ? 'risk' : 'normal'
}

export function approvalTitle(a: Pick<Approval, 'connectorId' | 'connectorName' | 'tool' | 'args'>): string {
  if (a.connectorId === COFRE) {
    const nome = typeof a.args['nome'] === 'string' ? a.args['nome'] : ''
    return nome ? L(`Pede a chave ${nome}`, `Asks for the ${nome} key`) : L('Pede um login', 'Asks for a login')
  }
  if (a.tool === LIGAR_CONTA) return L(`Pede pra ligar a conta do ${a.connectorName}`, `Asks you to connect your ${a.connectorName} account`)
  if (a.tool === ACCESS_REQUEST) return L(`Pede acesso a ${a.connectorName}`, `Asks for access to ${a.connectorName}`)
  if (BASH_TOOLS.has(a.tool)) return L('Rodar um comando no computador', 'Run a command on the computer')
  if (a.tool === 'navegador_clicar') return L('Clicar no navegador', 'Click in the browser')
  return `${a.connectorName} · ${toolLabel(a.tool)}`
}
