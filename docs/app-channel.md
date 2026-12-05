# Clara no app — contrato entre Tucano, backend e front

Status: em implementação (dez/2026). Substitui o Copiloto do mentor (`/mentor/copiloto`).
Preview aprovado: `~/Documents/DevStation/previews/clara-chat/index.html` · plano: `PLANO.md` ao lado.

```
navegador ──HTTPS (JWT do app)──▶ backend `src/clara-chat` ──HMAC──▶ Tucano `/app/v1` (agents.mentorfy.io)
                                        ▲                                   │ roda o agente "Clara · clientes"
                                        └──────── MCP de mentor (/mcp) ◀────┘ com token do próprio usuário
```

Regras de produto que valem para as três partes:
- Só a Clara responde. Não existe passar para a equipe, nem evento de "pessoa entrou".
- Cada pessoa vê só as próprias conversas. Membro do time só usa a Clara se o dono ligou "pode usar assistentes de IA" (`profile_role.permissions` contém `account:claude`, a mesma regra do conector do Claude), e só recebe as ferramentas das áreas dele.
- A Clara age apenas na conta de quem fala: o token do MCP é emitido por mensagem para aquela pessoa.

---

## 1. Tucano — API do Canal App (servidor a servidor)

Base: `https://agents.mentorfy.io/app/v1`. Nunca exposta ao navegador.

### Autenticação (HMAC)
Header `X-Tucano-App-Signature: t=<unix_seconds>,v1=<hex>` onde
`v1 = HMAC_SHA256(TUCANO_APP_SECRET, t + "." + METHOD + "." + PATH_WITH_QUERY + "." + RAW_BODY)` (`RAW_BODY` = "" no GET).
Recusar com 401 se a assinatura não bate ou `|agora - t| > 300`. Comparação em tempo constante.

Configuração no Tucano (env): `TUCANO_APP_SECRET`, `TUCANO_APP_AGENT` (handle do agente, ex. `clara-clientes`), `TUCANO_APP_CONNECTOR` (id do conector MCP de mentor), `TUCANO_APP_MAX_CONCURRENT` (padrão 3), `TUCANO_APP_ANTHROPIC_API_KEY` (as execuções do canal usam chave de API, nunca o login de assinatura). Sem `TUCANO_APP_SECRET` o canal fica desligado (404).

### Contato
`contact = { externalId, accountId, name, role: "owner" | "member", accountName }`
- `externalId` = profile id da Mentorfy de quem fala; `accountId` = mentorId (dono da conta).
- No Tucano, cada contato vira uma pessoa sintética (marcada como externa do app: sem chave, fora das listas de pessoas e dos canais) e tem **uma DM própria com o agente por conversa do app**. Conversas do app não aparecem nos canais internos nem entram no contexto de outros agentes.

### `POST /app/v1/messages`
```json
{
  "contact": { "externalId": "…", "accountId": "…", "name": "Ivox Marketing", "role": "owner", "accountName": "Ivox Marketing" },
  "conversationId": "conv_… | null",   // null = nova conversa
  "clientMessageId": "uuid",          // idempotência: repetir devolve o mesmo resultado
  "text": "≤ 8000 chars",
  "context": "≤ 6000 chars",          // bloco montado pelo backend (seção 2.3), entra como conteúdo externo da execução
  "connectorToken": "jwt",            // vai para o slot do contato no conector TUCANO_APP_CONNECTOR
  "attachments": [{ "name": "x.pdf", "mime": "application/pdf", "url": "https://…", "text": "…" }]  // text: opcional, ≤ 40000 chars, extraído pelo backend (PDF/CSV/XLSX)
}
```
Resposta `202 { "conversationId", "messageId", "queued": { "position": 2 } | null, "cursor": "…" }`. Passe `cursor` como `after` / `Last-Event-ID` na primeira conexão de eventos, para que uma resposta que termine antes de você assinar não seja perdida.
Erros: 400 inválido · 401 assinatura · 404 conversa de outro contato · 409 já existe resposta em andamento nessa conversa · 502 `connector token refresh failed` (o token não foi gravado e nada roda) · 503 canal pausado, ou `busy` quando a fila tem 50 mensagens.
`attachments[].text` vai para o bloco de conteúdo externo da execução, sob o nome do arquivo; o total de texto de anexos por mensagem é limitado a 60000 chars (o excedente vem com `[cortado]`). Imagens levam só nome, mime e url.

O token muda a cada mensagem: ao gravar um token diferente no slot, a conexão MCP em cache desse slot é descartada para a próxima chamada usar o novo `Authorization: Bearer`.

### `GET /app/v1/conversations/:id/events?contact=<externalId>` (SSE)
Aceita `Last-Event-ID` (ids crescentes por conversa; buffer em memória dos últimos 500 eventos por 15 min). Ping a cada 25 s.
| evento | data |
|---|---|
| `queued` | `{ position }` |
| `started` | `{ messageId }` |
| `step` | `{ messageId, stepId, tool, status: "running" \| "done" \| "failed" }` — `tool` é o nome cru da ferramenta |
| `delta` | `{ messageId, text }` — trecho a acrescentar |
| `message` | `{ message: { id, role: "agent" \| "contact", text, at } }` — texto final completo |
| `done` | `{ messageId, forMessageId }` (forMessageId = id da mensagem do contato que originou a resposta) |
| `failed` | `{ messageId?, forMessageId, reason: "error" \| "stopped" \| "timeout", detail? }` |

### `POST /app/v1/conversations/:id/stop` `{ contact }` → `204`
### `GET /app/v1/conversations/:id/messages?contact=&before=&limit=` → `{ messages: [...] }`

### Fila
Execuções do canal têm teto próprio (`TUCANO_APP_MAX_CONCURRENT`), separado dos agentes internos, e não ocupam as vagas deles.

---

## 2. Backend — `src/clara-chat` (prefixo global `/api/v1`)

Autenticação: `JwtAuthGuard` do app. Ator = `profile_id`; conta = `teamAccess.mentorId` quando é membro, senão o próprio id.

### 2.1 Endpoints
| método e rota | o que faz |
|---|---|
| `GET /clara/welcome` | `{ person: { firstName, role }, account: { name }, nextStep: NextStep \| null, suggestions: Suggestion[], access: "ok" \| "member_not_allowed" \| "plan_inactive" }` — sem LLM, rápido |
| `GET /clara/conversations?cursor=` | `{ items: ConversationSummary[], nextCursor }` |
| `GET /clara/conversations/:id` | `{ conversation: ConversationSummary, messages: ClaraMessage[] }` |
| `POST /clara/messages` | body `{ conversationId?, clientMessageId, text, screen?: { path, label }, lang, attachments? }` → `202 { conversationId, message: ClaraMessage, queued, pending, reply?: ClaraMessage }` — `reply` vem quando o backend responde na hora sem chamar a Clara (cumprimento, seção 2.7) |
| `GET /clara/conversations/:id/stream?lang=` | SSE (`@Sse`), aceita `Last-Event-ID` ou `?after=` |
| `POST /clara/conversations/:id/stop` | `204` |
| `POST /clara/messages/:id/feedback` | body `{ resolved: boolean }` |
| `POST /clara/messages/:id/cards/:cardId` | body `{ action: "confirm" \| "change" }` → envia a resposta do card como nova mensagem para a Clara |

Tipos:
```ts
type NextStep = { key: string; title: string; description: string; minutes: number; prompt: string };
type Suggestion = { icon: string /* lucide */; label: string; prompt: string };
type ConversationSummary = { id; title; status: "running" | "waiting" | "resolved" | "open"; lastMessageAt; snippet };
type ClaraMessage = {
  id; role: "user" | "clara"; text /* markdown, sem os blocos de card */; cards: Card[]; steps: StepView[];
  status: "complete" | "streaming" | "failed" | "stopped" | "pending"; feedback: "resolved" | "not_resolved" | null; createdAt;
};
type StepView = { id; label; status: "running" | "done" | "failed" };
```

### 2.2 Eventos do stream para o front
`queued {position}` · `started {messageId}` · `step {messageId, step: StepView}` (rótulo já traduzido) · `delta {messageId, text}` · `message {message: ClaraMessage}` (cards já extraídos) · `done {messageId}` · `failed {messageId?, reason: "offline" | "limit" | "error" | "stopped" | "timeout"}` · `pending {messageId}` (Tucano fora do ar: mensagem guardada, reenvio automático).

### 2.3 Bloco de contexto (campo `context` enviado ao Tucano)
```
Pessoa: {nome} — {Dono da conta | Membro do time (áreas: …)}
Conta: {nome da conta} · {n} produtos · {m} alunos ativos
Tela atual: {label} ({path})
Idioma: {pt-BR|en|es|fr}
Hoje: {AAAA-MM-DD} (America/Sao_Paulo)
```
Só dados da própria conta. Nada de e-mail, telefone ou dado financeiro.

### 2.4 Token do MCP
Um `mcp_oauth_grant` interno por (pessoa, conta) com `client_id = "mentorfy-clara"`, reaproveitado enquanto não revogado; `signMcpAccessToken` emite um JWT de 1 h por mensagem. Esse grant não aparece na lista de apps conectados do usuário.

### 2.5 Espelho local
`clara_conversation` e `clara_message` guardam texto final, cards, passos, feedback e `seen_at`. O histórico, o sino e os relatórios funcionam mesmo com o Tucano fora. Um vigia por execução persiste a resposta final; se ninguém viu a resposta até 5 s depois do `done`, entra um aviso no sino.

### 2.7 Cumprimento na hora
Primeira mensagem de uma conversa nova que é só um cumprimento (`oi`, `olá`, `bom dia`, `boa tarde`, `boa noite`, `e aí`, `hello`, `hi`, com ou sem "tudo bem?", até 30 caracteres): o backend não chama o Tucano. Grava e devolve em `reply` uma mensagem da Clara "Oi, {primeiro nome}! Por onde quer começar?" com um card `choice` "Sugestões para hoje": o próximo passo (se houver, com `description` "Seu próximo passo · uns N minutos") e mais duas sugestões do welcome. Não conta no limite diário.

### 2.6 Limites
200 mensagens por conta por dia e 8 por pessoa por minuto. Estourou: `failed {reason:"limit"}` com texto claro no front.

---

## 3. Protocolo de cards

A Clara escreve, no fim da resposta, blocos assim (um por card):

````
```mentorfy:card
{"type":"confirm","id":"grant-ana","title":"Liberar acesso","icon":"key-round","rows":[{"label":"Aluna","value":"Ana Paula"}],"confirmLabel":"Liberar agora","changeLabel":"É outro curso","undoable":true}
```
````

| tipo | campos |
|---|---|
| `confirm` | `id, title ≤80, icon?, rows[≤8]{label ≤40, value ≤120}, confirmLabel ≤30, changeLabel? ≤30, undoable: boolean` |
| `result` | `id, title, rows?, next?: { label ≤40, prompt ≤300 }` |
| `progress` | `id, title, done, total, items[≤12]{label, status: "done" \| "running" \| "pending"}, eta? ≤40` |
| `link` | `id, label ≤40, href` — só caminho interno do app, começando com `/` |
| `list` | `id, title ≤80, total?: number, items[≤20]{ title ≤60, subtitle? ≤80, meta? ≤30, progress? 0..100, href? }, more?: { label ≤40, href }` — pessoas ou itens ranqueados (quem acessou hoje, quem sumiu, progresso de um aluno por produto) |
| `metric` | `id, title ≤60, value ≤20 (texto já formatado), caption? ≤80, trend?: { direction: "up" \| "down" \| "flat", text ≤40 }, breakdown[≤6]?{ label ≤40, value ≤20 }` — um número grande |
| `chart` | `id, title ≤80, kind: "bar", unit? ≤12, series[1..12]{ label ≤30, value: number }` — barras horizontais desenhadas pelo front, sem biblioteca |
| `choice` | `id, title ≤80, options[2..6]{ label ≤60, description? ≤100, prompt ≤300 }` — escolher entre opções (qual André? faço para você ou te mostro onde?) |
| `outline` | `id, title ≤80, nodes[1..40]{ label ≤80, depth: 0 \| 1 \| 2, kind?: "product" \| "module" \| "step", detail? ≤40 }, confirmLabel? ≤30, changeLabel? ≤30` — prévia da estrutura de um curso; com `confirmLabel` funciona como `confirm` |
| `file` | `id, title ≤80, filename ≤80 (termina em .csv), columns[1..12] ≤40, rows[≤1000][] de strings ≤200` — o front gera o CSV e baixa no navegador |

Extras do `confirm`: `tone?: "default" \| "danger"` (`danger` + `undoable:false` mostra "Não dá para desfazer" em destaque) e `more?: number` ("e mais 34 mudanças" quando a lista de `rows` foi cortada). Uma mudança de valor vai em `value` como `antes → depois`.

Limite por card: 200 KB de JSON. Cards de dados (`list`, `metric`, `chart`, `file`) só podem trazer dados que a Clara leu com as ferramentas nesta conversa.

Resposta de `choice`: `POST /clara/messages/:id/cards/:cardId` com `{ action: "choose", option: <índice> }`; o backend grava a resposta no card e envia `options[i].prompt` como nova mensagem. `outline` com botões usa `confirm`/`change` como o `confirm`.

### Anexos
`POST /clara/messages` aceita `attachments?: [{ name, mime, url }]` (até 3; PDF, imagem, planilha; até 10 MB cada), com `url` de um upload feito antes pelo front no armazenamento que o app já usa. O backend repassa ao Tucano.

O backend valida, remove os blocos do texto e guarda os válidos em `cards`. Bloco inválido é descartado. Durante o `delta`, o front esconde qualquer bloco `mentorfy:card` parcial e mostra um esqueleto do card.

Resposta do card: `confirm` vira a mensagem "Pode fazer: {title}. [card {id} confirmado]"; `change` vira "Quero mudar algo antes: {title}. [card {id}]". A Clara só chama a ferramenta com `confirmRisk: true` depois de um `confirm`.
