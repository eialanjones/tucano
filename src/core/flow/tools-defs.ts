// The card tools as agents are told about them. They go in every message of every agent: each line has to earn its place.
import { L } from '../../shared/lang'
import type { ToolDef } from '../gateway'

type Props = Record<string, unknown>
const str = (description: string): Props => ({ type: 'string', description })
const bool = (description: string): Props => ({ type: 'boolean', description })
const list = (description: string, items: Props = { type: 'string' }): Props => ({ type: 'array', items, description })
const object = (description: string): Props => ({ type: 'object', description })
const step = { type: ['string', 'object'] }

function tool(name: string, description: () => string, properties: () => Props, required: string[] = []): ToolDef {
  return {
    name,
    get description() {
      return description()
    },
    get inputSchema() {
      return { type: 'object' as const, properties: properties(), ...(required.length ? { required } : {}) }
    }
  }
}

// `archives`: for who may also put a repeated card away.
const move = (archives: boolean): ToolDef =>
  tool('mover_cartao', () => L(archives ? 'core.flow.tools.moverOuArquivar' : 'core.flow.tools.moverCartao'), () => ({
    cartoes: list(L('core.flow.tools.argCards')),
    para: str(L(archives ? 'core.flow.tools.argToOrArchive' : 'core.flow.tools.argTo')),
    motivo: str(L(archives ? 'core.flow.tools.argReasonArchive' : 'core.flow.tools.argReason'))
  }), ['cartoes', 'para'])

const card = (): Props => str(L('core.flow.tools.argCard'))
// What creating and editing a card share.
const fields = (): Props => ({
  titulo: str(L('core.flow.tools.argTitle')),
  descricao: str(L('core.flow.tools.argDescription')),
  tipo: str(L('core.flow.tools.argType')),
  categoria: str(L('core.flow.tools.argCategory')),
  projeto: str(L('core.flow.tools.argProject')),
  urgente: bool(L('core.flow.tools.argUrgent')),
  prazo: str(L('core.flow.tools.argDue')),
  campos: object(L('core.flow.tools.argFields')),
  depende_de: list(L('core.flow.tools.argAfter')),
  responsavel: str(L('core.flow.tools.argLead')),
  documentos: list(L('core.flow.tools.argDocs'))
})

export const FLOW_CARD_TOOLS: ToolDef[] = [
  tool('ver_quadro', () => L('core.flow.tools.verQuadro'), () => ({
    quadro: str(L('core.flow.tools.argBoard')),
    etapa: str(L('core.flow.tools.argStageFilter')),
    responsavel: str(L('core.flow.tools.argWho')),
    projeto: str(L('core.flow.tools.argProject')),
    busca: str(L('core.flow.tools.argSearch')),
    so_meus: bool(L('core.flow.tools.argMine'))
  })),
  tool('ver_cartao', () => L('core.flow.tools.verCartao'), () => ({ cartao: card(), passo: str(L('core.flow.tools.argOneStep')) }), ['cartao']),
  tool('criar_cartao', () => L('core.flow.tools.criarCartao'), () => ({
    ...fields(),
    passos: list(L('core.flow.tools.argSteps'), step),
    quadro: str(L('core.flow.tools.argBoard')),
    etapa: str(L('core.flow.tools.argStage')),
    comecar: bool(L('core.flow.tools.argStart')),
    diferente: bool(L('core.flow.tools.argDifferent'))
  }), ['titulo']),
  tool('editar_cartao', () => L('core.flow.tools.editarCartao'), () => ({
    cartao: card(),
    ...fields(),
    passos_novos: list(L('core.flow.tools.argSteps'), step),
    passos_editar: list(L('core.flow.tools.argStepsEdit'), { type: 'object' }),
    passos_tirar: list(L('core.flow.tools.argStepsRemove')),
    passos_dar: list(L('core.flow.tools.argStepsGive'), { type: 'object' })
  }), ['cartao']),
  tool('assumir_cartao', () => L('core.flow.tools.assumirCartao'), () => ({ cartao: card() }), ['cartao']),
  tool('andamento_cartao', () => L('core.flow.tools.andamentoCartao'), () => ({
    cartao: card(),
    texto: str(L('core.flow.tools.argProgress')),
    feitos: list(L('core.flow.tools.argDone')),
    resultado: str(L('core.flow.tools.argResult')),
    espera: object(L('core.flow.tools.argWait')),
    volta: list(L('core.flow.tools.argReopen')),
    prs: list(L('core.flow.tools.argPrs'))
  }), ['cartao', 'texto']),
  move(false),
  tool('comentar_cartao', () => L('core.flow.tools.comentarCartao'), () => ({ cartao: card(), texto: str(L('core.flow.tools.argComment')) }), ['cartao', 'texto'])
]

// With the plan on: the scope closes at the start, and urgent takes a reason.
const urgentWhy = (): Props => ({ motivo_urgente: str(L('core.flow.tools.argUrgentWhy')) })
const FOCUS: Record<string, () => Props> = {
  criar_cartao: urgentWhy,
  editar_cartao: () => ({ ...urgentWhy(), passos_novos: list(L('core.flow.tools.argStepsNewFocus'), step), descobri: list(L('core.flow.tools.argFound'), { type: 'object' }) })
}
export const withFocus = (all: ToolDef[]): ToolDef[] =>
  all.map((t) => {
    const more = FOCUS[t.name]
    return more ? tool(t.name, () => t.description, () => ({ ...(t.inputSchema.properties as Props), ...more() }), t.inputSchema.required as string[]) : t
  })

const MOVES_OR_ARCHIVES = move(true)
export const withArchive = (all: ToolDef[]): ToolDef[] => all.map((t) => (t.name === MOVES_OR_ARCHIVES.name ? MOVES_OR_ARCHIVES : t))
