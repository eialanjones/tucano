// A client on the phone: whoever the team linked to this WhatsApp in the Mentorfy CRM, and what of their own account
// the agent may look up for them. The list is closed and the account is filled in here, never by the voice: a field
// that picks an account isn't offered, and is thrown away if it comes. The CRM's own answers mix in what is the
// team's (notes, who sold, scores), so those come back field by field; the ones on the client's own content are
// tied to the account by the server too.
import type { Connector } from '../../shared/types'
import type { Lookup, LookupDeps, ReadTool } from './lookups'

export interface Client {
  id: string
  name: string
  email: string
  by: 'time' | 'telefoneDoCadastro' // linked by someone of the team, or the phone on the client's own record
}

const CRM = /^https:\/\/api\.mentorfy\.io\/mcp\/staff\b/
const WHOSE = ['mentor', 'mentorId', 'profileId', 'userId', 'asProfile', 'telefone', 'jid']
// What the content tools add for the assistant of whoever owns the account: it may name people of the team, or say
// whether someone who isn't this client's student exists on the platform.
const ASIDE = new Set(['hints', 'suggestedNextActions', 'madeBy', 'appliedFilters'])
const IDENTIFY_MS = 3_000 // the phone is ringing meanwhile

interface Own {
  field: 'mentor' | 'mentorId' | 'profileId'
  about?: string // in place of the tool's own words, when those are for the team
  only?: Record<string, readonly string[]> // the values a field may have
  keep?: readonly string[] | Record<string, readonly string[]> // the fields that go back, at any depth; by section when there is one
}

const MONEY = ['receivables', 'title', 'installmentNumber', 'installmentTotal', 'paymentForm', 'dueDate', 'amountReais', 'amountCents', 'currency', 'status', 'receivedAt', 'summary', 'totalReais', 'receivedReais', 'pendingReais', 'overdueReais', 'totalCents', 'receivedCents', 'pendingCents', 'overdueCents']
const PLAN = ['Max_Mentorias', 'Max_Clientes', 'Max_Participantes', 'Max_Duracao', 'Max_Minutos', 'Vitrine_Personalizavel', 'Times', 'Armazenamento', 'Banda', 'Agendafy', 'IA_Videos', 'Meeting', 'Aplicativo', 'Comunidade', 'Onboarding', 'Concierge', 'Alunos_Ativos', 'Formularios', 'Grupos', 'Assentos', 'Dominio_Proprio', 'Conector_Claude', 'Transcricao']

const OWN: Record<string, Own> = {
  listProducts: { field: 'mentor' },
  getProductStructure: { field: 'mentor' },
  getProductTypes: { field: 'mentor' },
  getShowcaseDraft: { field: 'mentor' },
  searchClient: { field: 'mentor' },
  getClientProducts: { field: 'mentor' },
  getClientsByProduct: { field: 'mentor' },
  verVisualDaAreaDoAluno: { field: 'mentor' },
  verCliente: { field: 'profileId', about: 'O cadastro da pessoa: nome, e-mail, telefone, país e se a área do aluno está bloqueada.', keep: ['name', 'email', 'phone', 'country', 'member_area_blocked'] },
  verClienteDetalhes: {
    field: 'profileId',
    about: 'Uma parte da conta, escolhida em section: estatisticas (alunos, interações e acessos nos últimos dias; days diz quantos), produtosCriados (os produtos com quantos alunos têm acesso e o progresso), notasFiscais (notas emitidas para a pessoa e o que falta no cadastro fiscal), chamados (pedidos de suporte da pessoa e em que situação estão), creditosIA (saldo de créditos de IA).',
    only: { section: ['estatisticas', 'produtosCriados', 'notasFiscais', 'chamados', 'creditosIA'] },
    keep: {
      estatisticas: ['periodoEmDias', 'alunos', 'interacoes', 'acessos', 'data', 'date', 'count', 'total', 'days_in_period', 'last_access_at'],
      produtosCriados: ['data', 'title', 'totalWithAccess', 'totalParticipating', 'avgProgress', 'pendingEssayCorrections', 'total'],
      notasFiscais: ['notas', 'competence_year', 'competence_month', 'amount_cents', 'currency', 'status', 'issued_at', 'situacaoFiscal', 'isComplete', 'missingFields'],
      chamados: ['tickets', 'title', 'status', 'created_at', 'resolved_at', 'total'],
      creditosIA: ['balance', 'hasActivePlan', 'monthlyTotal', 'monthlyConsumed', 'monthlyAvailable', 'oneOffAvailable', 'totalAvailable']
    }
  },
  verContasAReceber: { field: 'profileId', about: 'O que a pessoa tem a pagar à Mentorfy: parcelas, vencimentos, o que já foi pago e o que está atrasado.', only: { action: ['doCliente'] }, keep: MONEY },
  verPlanos: { field: 'profileId', about: 'O plano contratado pela pessoa: o que inclui, valor e parcelas.', only: { action: ['planoDoCliente'] }, keep: ['planoNegociado', 'titulo', 'valorTotal', 'currency', 'parcelas', 'paymentMode', 'bonus', 'name', ...PLAN] },
  verImplementacao: { field: 'mentorId', about: 'O andamento da implementação da conta: datas do plano e quantos passos já foram concluídos.', only: { action: ['mentor'] }, keep: ['resumo', 'implementationStartDate', 'planName', 'planStartDate', 'planExpirationDate', 'targetStartDate', 'checklistCompletedCount', 'checklistTotalCount', 'planItens', ...PLAN] },
  verReunioes: { field: 'mentorId', about: 'As reuniões que a pessoa já teve com a Mentorfy: data, duração e com quem.', only: { action: ['doCliente'] }, keep: ['meetingAt', 'durationMin', 'conductedByName'] }
}

// What a client may have changed in their own account. Each is tied to the account by the server too. What they owe
// Mentorfy, their plan, and deleting the account itself aren't tools of this list, so they can't be asked for.
const CHANGES: Record<string, 'mentor' | 'mentorId'> = {
  createClient: 'mentor',
  updateClientAccess: 'mentor',
  bulkUpdateClientAccess: 'mentor',
  createProduct: 'mentor',
  updateProduct: 'mentor',
  manageModules: 'mentor',
  manageSteps: 'mentor',
  manageTracks: 'mentor',
  manageClasses: 'mentor',
  manageCategories: 'mentor',
  publishShowcase: 'mentor',
  updateShowcaseImages: 'mentor',
  editarVisualDaAreaDoAluno: 'mentor',
  gerenciarTimeDoMentor: 'mentorId'
}

// Too much to do on a call: what deletes, and what reaches many at once. It is never run from here: the agent lists
// it to the person by message and does it once they confirmed in writing.
export function heavy(name: string, args: Record<string, unknown>): boolean {
  if (/^bulk/i.test(name) || args['allProducts'] === true) return true
  if (/^(delete|merge|removeModules|removeStep)$/.test(String(args['action'] ?? ''))) return true
  return ['clientIds', 'studentIds', 'productIds'].some((k) => Array.isArray(args[k]) && (args[k] as unknown[]).length > 1)
}

const crmOf = (deps: LookupDeps): Connector | undefined => deps.connectors().find((c) => CRM.test(c.url ?? '') && c.scope !== 'person' && deps.up(c))

// Only the allowed fields, wherever they are. A field the list doesn't name is left out, with all it holds.
export function kept(v: unknown, keep: ReadonlySet<string>): unknown {
  if (Array.isArray(v)) return v.map((x) => kept(x, keep))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (keep.has(k) ? [[k, kept(x, keep)]] : [])))
  return v
}

function without(v: unknown, drop: ReadonlySet<string>): unknown {
  if (Array.isArray(v)) return v.map((x) => without(x, drop))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (drop.has(k) ? [] : [[k, without(x, drop)]])))
  return v
}

// The tool as this caller's call sees it: no field that says whose account it is, and only the choices allowed.
function narrowed(tool: ReadTool, own: Own): ReadTool {
  const s = (tool.inputSchema ?? {}) as { properties?: Record<string, Record<string, unknown>>; required?: string[] }
  // `confirmRisk` is the program's to say, once the person said yes.
  const properties = Object.fromEntries(
    Object.entries(s.properties ?? {})
      .filter(([k]) => !WHOSE.includes(k) && k !== 'confirmRisk')
      // With its choices cut, a field's own words would still name the rest.
      .map(([k, p]) => [k, own.only?.[k] ? { type: 'string', enum: own.only[k] } : own.about ? { ...p, description: undefined } : p])
  )
  return {
    ...tool,
    description: own.about ?? tool.description.replace(/^Age na conta do mentor indicado em "mentor"\.\s*/, ''),
    inputSchema: { type: 'object', properties, required: (s.required ?? []).filter((k) => k in properties) }
  }
}

export function clientLookups(deps: LookupDeps, agentId: string, client: Client, head: string): Lookup[] {
  const agent = deps.agent(agentId)
  const crm = crmOf(deps)
  const grant = crm && agent?.grants[crm.id]
  if (!agent || agent.archived || !crm || (grant !== 'read' && grant !== 'read_write')) return []
  return deps.tools(crm.id).flatMap((t): Lookup[] => {
    const own = Object.hasOwn(OWN, t.name) ? OWN[t.name] : undefined
    if (!own || t.cls !== 'read' || !t.enabled || t.highRisk) return []
    const tool = narrowed(t, own)
    const names = new Set(Object.keys((tool.inputSchema as { properties: object }).properties))
    return [
      {
        key: t.name,
        connector: crm,
        tool,
        head,
        bind: (args) => {
          const mine = Object.fromEntries(Object.entries(args).filter(([k]) => names.has(k)))
          for (const [k, allowed] of Object.entries(own.only ?? {})) {
            if (allowed.length === 1) mine[k] = allowed[0]
            else if (typeof mine[k] !== 'string' || !allowed.includes(mine[k] as string)) return undefined
          }
          return { ...mine, [own.field]: client.id }
        },
        pick: (text, args) => {
          let data: unknown
          try {
            data = JSON.parse(text)
          } catch {
            return undefined // cut for being too long, or not the shape it is known by: nothing of it goes back
          }
          if (!data || typeof data !== 'object') return undefined
          if (!own.keep) return JSON.stringify(without(data, ASIDE))
          const fields = Array.isArray(own.keep) ? own.keep : (own.keep as Record<string, readonly string[]>)[String(args['section'])]
          return fields && JSON.stringify(kept(data, new Set(fields)))
        }
      }
    ]
  })
}

// What the agent itself may use of the connectors while it helps on a client's call (Runner's `within`): the plain
// reads of that account's own content. The rest it does through the lists above, or passes on to the team.
export function withinAccount(client: { id: string }): { tool(c: Connector, name: string): boolean; call(c: Connector, name: string, args: Record<string, unknown>): boolean } {
  const tool = (c: Connector, name: string): boolean => CRM.test(c.url ?? '') && c.scope !== 'person' && Object.hasOwn(OWN, name) && !OWN[name]!.keep
  return { tool, call: (c, name, args) => tool(c, name) && args[OWN[name]!.field] === client.id && WHOSE.every((k) => k === OWN[name]!.field || args[k] === undefined) }
}

export function clientChanges(deps: LookupDeps, agentId: string, client: Client, head: string): Lookup[] {
  const agent = deps.agent(agentId)
  const crm = crmOf(deps)
  if (!agent || agent.archived || !crm || agent.grants[crm.id] !== 'read_write') return []
  return deps.tools(crm.id).flatMap((t): Lookup[] => {
    const field = Object.hasOwn(CHANGES, t.name) ? CHANGES[t.name] : undefined
    if (!field || !t.enabled || t.highRisk) return []
    const tool = narrowed(t, { field })
    const properties = (tool.inputSchema as { properties: object }).properties
    const risky = Object.hasOwn(((t.inputSchema ?? {}) as { properties?: object }).properties ?? {}, 'confirmRisk')
    return [
      {
        key: t.name,
        connector: crm,
        tool,
        head,
        changes: true,
        bind: (args) => ({ ...Object.fromEntries(Object.entries(args).filter(([k]) => Object.hasOwn(properties, k))), ...(risky ? { confirmRisk: true } : {}), [field]: client.id }),
        pick: (text) => {
          try {
            return JSON.stringify(without(JSON.parse(text), ASIDE))
          } catch {
            return '' // done all the same
          }
        }
      }
    ]
  })
}

// Whose WhatsApp is calling, or undefined: not linked, linked to more than one, or no answer in time.
export async function clientOf(deps: LookupDeps, phone: string, chat: string): Promise<Client | undefined> {
  const crm = crmOf(deps)
  if (!crm || !/^\d{8,15}$/.test(phone)) return undefined
  let timer: NodeJS.Timeout | undefined
  try {
    const r = await Promise.race([
      deps.call(crm.id, 'buscarClientes', { action: 'doTelefone', telefone: phone, jid: chat }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), IDENTIFY_MS)
        timer.unref()
      })
    ])
    if (!r || r.isError) return undefined
    const c = (JSON.parse(deps.text(r)) as { cliente?: { id?: unknown; name?: unknown; email?: unknown; vinculo?: unknown } | null }).cliente
    if (!c || typeof c.id !== 'string' || !c.id || (c.vinculo !== 'time' && c.vinculo !== 'telefoneDoCadastro')) return undefined
    return { id: c.id, name: typeof c.name === 'string' ? c.name : '', email: typeof c.email === 'string' ? c.email : '', by: c.vinculo }
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
