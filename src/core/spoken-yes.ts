// A yes said out loud, for what can't be undone (calls and meetings). Only a plain yes counts: a doubt, a question,
// a condition or a no is not one, and then it is asked again. Judged here and never by the voice's model.
const plain = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}?]+/gu, ' ')
    .trim()

const word = (list: string): RegExp => new RegExp(`(?<![\\p{L}])(?:${list})(?![\\p{L}])`, 'u')
const NO = word('nao|nunca|jamais|nem|pare|espera|espere|perai|calma|cancela|cancele|deixa|deixe|negativo|melhor|talvez|acho|depois|antes|mas|so|somente|apenas|menos|exceto|se|quase|sera|not|don t|dont|stop|wait|cancel|maybe|but|only|except|if|later|never')
// "Para" stops it, and is also "to" ("pode mandar para o Rafa").
const HALT = /(?:^|(?<![\p{L}]))para(?: (?:com isso|ai|tudo|agora))?$|^para(?: |$)/u
// A yes to something else: "sim, estou ouvindo", "pode falar", "pode repetir", "claro que...".
const ELSE = word('ouvindo|escutando|ouvi|escutei|ouve|fala|falar|falando|repete|repetir|repita|explica|explicar|continua|continuar|dizer|diz|que|qual|quais|quem|como|quando|onde|quanto|quantos|quantas|hearing|listening|hear|speak|repeat|explain|what|which|who|how|when|where')
const LEAD = /^(?:(?:ah|e|eh|oi|entao|ta|bom|ok|okay|beleza|certo|hum|aham|uhum|well|so)(?: |$))+/u
const VERBS = 'fazer|apagar|excluir|deletar|remover|tirar|mudar|trocar|alterar|criar|mandar|enviar|seguir|ir'
// "Pode sim, pode apagar", "claro, pode fazer": what comes before the yes itself.
const AGREES = new RegExp(`^(?:(?:pode sim|pode|claro que sim|claro|isso mesmo|isso ai|isso|exato|exatamente|sim) )+(?=(?:pode (?:${VERBS})|sim)(?: |$)|(?:apaga|exclui|deleta|remove|tira|faz|manda|envia|muda|troca)(?: por favor)?$)`, 'u')
const YES = /^(?:(?:sim|com certeza|confirmo|confirmad[oa]|autorizo|autorizad[oa]|positivo|vai em frente|pode (?:fazer|apagar|excluir|deletar|remover|tirar|mudar|trocar|alterar|criar|mandar|enviar|seguir|ir)|yes|yeah|yep|sure|go ahead|confirmed|confirm|do it|please do)(?: |$)|(?:pode|pode sim|pode ser|claro|claro que sim|isso|isso mesmo|isso ai|exato|exatamente|manda ver|faz isso|faca isso)(?: por favor)?$)/u
// "No" is a refusal in English and "in the" in Portuguese ("pode apagar no curso novo"): only at an end of what was said.
const ENGLISH_NO = /^no(?: |$)| no$/u
const MAX_WORDS = 14 // a yes is short: a long sentence says something else too

// `name`: the agent's, which people say with it ("Clara, pode apagar").
export function saidYes(text: string, name = ''): boolean {
  const said = plain(text)
  if (!said || said.includes('?') || said.split(' ').length > MAX_WORDS) return false
  const first = plain(name).split(' ')[0]
  const bare = first ? said.split(' ').filter((w) => w !== first).join(' ') : said
  if (NO.test(bare) || HALT.test(bare) || ENGLISH_NO.test(bare) || ELSE.test(bare.replace(/^claro que sim(?= |$)/u, 'sim'))) return false
  const said1 = bare.replace(LEAD, '')
  // "Isso apaga" may be a worry, and "sim, estou aqui" answers whether they are there.
  if (/^isso (?:apaga|exclui|deleta|remove|tira|faz|manda|envia|muda|troca)(?: |$)/u.test(said1) || /(?:^| )(?:estou|to|tou) (?:aqui|ouvindo|te ouvindo)(?: |$)/u.test(said1)) return false
  return YES.test(bare) || YES.test(said1) || AGREES.test(said1)
}

// A plain no. Doubt, "wait" and "I didn't get it" refuse nothing: it is asked again.
const REFUSES = /^(?:nao(?: nao)*(?: (?:deixa(?: isso)?(?: (?:pra|para) la)?|melhor nao|pare|cancela(?: .*)?|cancele(?: .*)?|obrigad[oa]|quero|pode|precisa|apaga|apague|faz|faca|autorizo|confirmo|manda|mande|exclui|mexe)(?: .*)?)?|negativo|cancela(?: .*)?|cancele(?: .*)?|deixa(?: isso)? (?:pra la|para la|quieto)|para com isso|de jeito nenhum|melhor nao|no(?: thanks| don t.*)?|don t(?: .*)?|do not(?: .*)?|cancel(?: .*)?|stop)$/u
const UNSURE = word('sim|entendi|sei|espera|espere|perai|calma|certeza|yes|sure|wait')

export function saidNo(text: string, name = ''): boolean {
  const said = plain(text)
  if (!said || said.includes('?') || said.split(' ').length > MAX_WORDS) return false
  const first = plain(name).split(' ')[0]
  const bare = (first ? said.split(' ').filter((w) => w !== first).join(' ') : said).replace(LEAD, '')
  return REFUSES.test(bare) && !UNSURE.test(bare)
}
