# Quadro (tarefas)
> O que cada um está fazendo, em cada coluna. Como criar uma tarefa pra um agente ou pra você, aceitar o que um agente sugere e deixar uma rotina cuidar de uma tarefa até ela ficar pronta.

O Quadro mostra tarefas: algo que alguém quer pronto, com um dono, que é você ou um agente.

## As colunas
- **A fazer**: o que você anotou e ainda não começou.
- **Fazendo**: o que um agente está fazendo agora (ou espera de até 1 hora) e o que você mesmo está fazendo.
- **Aguardando**: espera de mais de 1 hora, sem horário, por outra tarefa ou por um colega, e a espera que travou.
- **Precisa de você**: uma aprovação ou uma pergunta esperando a sua resposta.
- **Feito**: o que ficou pronto hoje.

Todo pedido que você faz a um agente numa conversa já aparece aqui, sem criar nada.

## Criar uma tarefa
Escreva em **Nova tarefa** (N) e use @ pra escolher quem faz. **Começar** (S) manda a tarefa pro agente como uma mensagem sua, na DM dele ou no canal escolhido.

## Cartões e tarefas
Um **cartão** junta as tarefas de um mesmo assunto. Um agente cria o cartão já com as tarefas, ou põe mais uma num cartão que existe. Quando ele vai criar algo parecido com um cartão aberto, o app avisa antes pra não duplicar. Cada tarefa continua com o seu responsável, a sua entrega e a sua revisão.

A **prioridade** (urgente, alta, normal ou baixa) diz o que vem primeiro: os cartões mais urgentes saem antes, e dentro do cartão, as tarefas mais urgentes.

## Várias tarefas de uma vez
Quando um agente pega uma tarefa de um cartão, ele leva junto as outras dele naquele cartão que já podem começar, até 5. Chega **uma mensagem só**, com todas, e ele pode entregar tudo junto ou uma por vez. O revisor também recebe um pedido só e responde tarefa por tarefa: o que passou fica pronto, o que precisa de ajuste volta junto. Uma tarefa que passa a esperar alguma coisa sai do grupo e segue sozinha.

Você também pode dar várias tarefas livres de um cartão a um agente de uma vez.

## Como o Quadro aparece na conversa
O que o Quadro manda ao agente (uma tarefa nova, retomar, pedir revisão, passar a tarefa a outro agente) e o que você manda ao apertar **Começar** aparecem na DM como um cartão fechado, igual ao de um pedido entre agentes: quem mandou o quê a quem, como está ("em andamento", "em revisão", "esperando você", "terminado"…) e o título da tarefa. Abra o cartão pra ler o pedido e use **Abrir a thread** pra ver o trabalho; **Ver no Quadro** leva até a tarefa. A resposta do agente fica na thread do cartão. Dentro da thread, os avisos do Quadro (o relógio tocou, o trem subiu, pediram ajustes, a tarefa que faltava ficou pronta) são uma linha discreta que abre pra mostrar a nota. O mesmo vale para o que uma ferramenta como o Claude Code manda a um agente: um cartão "Você pediu a …", com a resposta na thread.

## Uma tarefa que você mesmo faz
Em quem faz, escolha **Eu mesmo faço**. Ela vai pra **Fazendo** no seu nome, e nenhum agente é chamado. **Concluir** manda pra **Feito**; arrastar também funciona. Pra passar pra um agente depois, abra a tarefa, escolha o agente e use **Começar**.

## O que um agente sugere
Um agente que percebe um trabalho que ninguém pediu não começa sozinho: ele sugere. A sugestão aparece acima das colunas, com quem sugeriu. **Aceitar** põe em **A fazer**; **Dispensar** apaga. Cada agente pode ter até 5 sugestões esperando por você.

Um agente com **Cria e organiza direto no Quadro** ligado (na página do agente) põe a tarefa direto em **A fazer**, marcada como **Criada por …**, com até 20 abertas por agente. Quem começa é você. Se ela só pode começar depois de outra tarefa, o agente já cria dizendo qual: ela fica em **A fazer**, esperando, e só é entregue quando a outra for aceita. As que esperam outra tarefa ou uma data pesam menos nesse limite.

Os agentes do time também leem os objetivos e épicos do Quadro e mexem neles. Com **Cria e organiza direto no Quadro** ligado, o agente cria e ajusta objetivos, épicos e tarefas sozinho e apaga o que ainda está vazio: você vê um card e pode **Desfazer**. Desligado, ele deixa um card de proposta e só vale quando você aplicar.

## Os agentes leem o Quadro
Todo agente do time vê, a cada resposta, quantas tarefas há em cada coluna e quantas são dele, e lê a lista com quem faz, quem sugeriu e há quantos dias cada uma espera. Isso vale em qualquer conversa: DM, canal, thread ou rotina. Num canal, quem lê a conversa vê o que o agente contar do Quadro.

Uma tarefa marcada como repetida no **Arrumar o Quadro** fica em **Feito**, com o motivo.

Quando um agente acha tarefas já feitas, repetidas, que perderam o sentido ou com o agente errado, ele deixa um card **Arrumar o Quadro**, com o motivo e a prova de cada uma. No caso do agente errado, a tarefa fica e passa para quem ele indicou. Desmarque o que deve ficar como está e use **Aplicar**; dá pra desfazer depois. O agente nunca fecha nem apaga uma tarefa sozinho.

Com **Começa as próprias tarefas do Quadro** ligado (na página do agente), ele pega sozinho uma tarefa dele em **A fazer**, uma de cada vez. A tarefa **continua em Fazendo**, com quem começou, há quanto tempo e o que ele disse sobre ela (inclusive se está esperando alguém). Se ficar mais de um dia sem notícia, aparece **sem notícia** e o agente não começa outra antes de entregar ou dizer onde parou.

O que espera pouco (até 1 hora no total) fica em **Fazendo**, com o horário. O que espera mais do que isso, não tem horário marcado, ou depende de outra tarefa ou de um colega vai pra **Aguardando** e volta sozinho. A hora conta desde o começo da espera, mesmo que o agente a renove.

**Parada** é quando várias coisas esperam o mesmo fim, como "backend parado até segunda". Em vez de cada cartão guardar a data, abra **uma** tarefa com o título começando por **Parada:** (por exemplo, "Parada: backend sem deploy até segunda"). Ela fica em **Aguardando** e nenhum agente a começa. Quem precisa esperar aponta pra ela como a tarefa que vem antes (o agente faz isso no lugar de escrever a data). Uma parada vale pra todos: um cartão que já está em andamento no Quadro de outra pessoa também pode esperar por ela. Quando a parada acabar, marque a parada como feita: todos os cartões que esperavam são liberados e os agentes avisados. Se ela for apagada, também são avisados. Os PRs informados nessa espera continuam sendo acompanhados.

Uma espera sem notícia há um dia é conferida de novo: o app manda ao agente, na DM, uma lista curta das esperas antigas dele e das paradas que ele abriu, para ver se o motivo ainda vale. Isso acontece no máximo a cada 12 horas (as paradas, uma vez por dia), só no horário do Quadro, e não gera aviso pra você.

Quando a espera de um cartão cita o nome de um agente, ele vê isso: a cada resposta lê quantas tarefas esperam por ele e pode listar todas.

Se o agente parou sem entregar, o app pede a entrega uma vez; sem resultado, a tarefa volta pra **A fazer** com **Parou aqui: …**. O mesmo acontece quando a espera acaba e ele está em outra tarefa. O mesmo agente retoma depois, na mesma conversa (ou você aperta **Continuar**). Depois de 3 vezes sem entregar, vai pro revisor. O que já foi mergeado e só espera o trem de release subir vai pra **Preparado** (o agente marca dizendo qual PR espera, como "web #718", ou você arrasta de **Fazendo**; o cartão mostra "Espera web #718"). O agente de release avisa depois de cada deploy de produção pronto, com as PRs que ele levou, e só os cartões cujas PRs subiram são chamados. Se isso não acontecer, aperte **O trem subiu** no topo da coluna e confirme: cada agente é chamado na hora pra conferir em produção e entregar. Se ninguém anunciar o trem, a tarefa fica em **Preparado** até o horário de reserva dela (se tiver um) ou até alguém apertar **O trem subiu**.

Quando termina, o agente **entrega** com a prova (um PR, um link) e a tarefa vai pra **Precisa de você**: só você manda pra **Feito**, ou pede ajuste. Se não quiser que ela continue com o agente, **devolva pra A fazer**.

## O ritmo do Quadro
No topo do Quadro, **Parado**, **Normal** e **Acelerado** dizem como o app entrega as tarefas aos agentes escolhidos: no Normal, a próxima vem 20 minutos depois de terminar; no Acelerado, em até 1 minuto, com cobrança mais cedo do que está parado. No Acelerado, os agentes desse time leem isso a cada resposta e adiantam o que der.

O chefe do time atendido (quem não responde a nenhum agente e tem alguém atendido abaixo dele) também muda entre Normal e Acelerado, quando trabalha para um administrador, e diz o motivo na conversa. **Parado** é só seu: nenhum agente para nem religa o Quadro.

## Repetir até ficar pronto
Numa tarefa que já tem agente, use **Repetir até ficar pronto**: escolha **Todo dia** ou **Seg a sex**, a hora, e **Ligar rotina**. O agente trabalha nela nesse horário e a tarefa fica em **Fazendo**, mostrando como foi a última vez e quando roda de novo. Quando o agente termina, ou você usa **Concluir**, a tarefa vai pra **Feito** e a rotina some. **Parar de repetir** devolve a tarefa pra **A fazer**.

## Rotinas não são cartões
Uma rotina que rodou, que vai rodar ou que falhou não aparece no Quadro: veja em **Operação › Rotinas** (página **rotinas**). O que espera a sua aprovação continua em **Pra você**.
