# Limites, uso e pausa
> Limite mensal de cada agente, teto por resposta, quando um trabalho para, respostas cortadas ou que tentam de novo, Uso e limites, Boletim, pausar tudo e horário de silêncio.

## Limite do mês
Por padrão, um agente não tem limite no mês. Pra pôr, ligue **Pôr limite no mês** na aba **Perfil** dele (sugere 2 milhões de tokens). Pra agentes novos: **Configurações › Agentes** › **Limites** › **Limite padrão por agente**. Conferido antes de cada resposta; ler do cache conta 10%. Passou de 80%, aparece uma linha na conversa (sem notificação). Bateu, o agente para até o mês virar ou você subir o limite, por **Aumentar o limite de …**.

## Teto por resposta
**Limite por resposta (% do limite do mês)**, 10% por padrão. Chegou nele, o agente pausa. Se estava avançando, segue sozinho até 10 vezes seguidas, enquanto o mês tiver espaço; depois pergunta: **Continuar** segue de onde parou. Desligue em **Continuar sozinho**, no mesmo lugar.

## Quando um trabalho para
Uma mensagem segue até o trabalho ficar pronto, sem número de respostas pra parar (**Respostas seguidas entre agentes** não existe mais). O freio é a falta de avanço:
- 3 respostas seguidas que não mudaram nada;
- a mesma resposta, ou o mesmo pedido ao mesmo agente, voltando 3 vezes;
- 2 horas sem nada novo;
- 100 respostas no mesmo trabalho.

Aí fica a nota **Parei este trabalho**: por quê, o que ficou pronto e onde parou. **Continuar** retoma dali; ou escreva na conversa o que mudar.

## Respostas cortadas
- **Considerar travado após (min sem sinal)**, 20 min por padrão: sem texto nem ferramenta terminando nesse tempo, a resposta é cortada. Trabalho longo que anda não é cortado.
- Um agente que repete a mesma coisa, com o mesmo resultado, várias vezes, é parado ("Parecia um loop").
- Falha passageira (sem internet, serviço ocupado, janela do plano, computador desligado): a resposta espera e tenta de novo por umas 2 horas, em **Esperando pra tentar de novo**. Outros erros voltam na hora.
- O app fechou no meio: ao abrir, o trabalho continua, faça o tempo que for (com **Continuar sozinho** ligado).

## Uso e limites
A tela **Uso e limites** (Usage and limits) mostra o total bruto de tokens do mês e do gráfico diário (com a parte relida do cache), o uso por agente e onde vai fechar, o uso por modelo, os **Bastidores** (roteador, memória e Tuca) e os **Recibos recentes**. Como o limite conta o cache a 10%, as linhas dos agentes não somam o total do mês. Na assinatura do Claude ou do Codex, mostra a **Janela de 5 horas** e a **Semana**. **Valeria na API** estima o custo na API; na assinatura, não é cobrado.

## Boletim
O **Boletim** (Report) mostra a semana: quantas respostas terminaram bem, por agente e por tarefa, e o que falhou, foi cortado ou recusado, com link pra resposta. Setas ← → trocam a semana.

## Pausar tudo
**Pausar o time**, no menu da conta (pé da barra lateral), pausa tudo: nenhum agente começa a trabalhar e nenhuma rotina roda. O que já está rodando termina. Ali também retoma.

## Horário de silêncio
Em **Configurações › Agentes** › **Rotinas** › **Horário de silêncio**: rotinas e gatilhos esperam e rodam quando ele acaba. O que você mandar continua sendo respondido.

## Como usar as contas
Em **Configurações › Modelos › Contas** fica **Como usar as contas**, com duas opções:
- **Cada agente na conta dele**: cada agente roda na conta dele; o **Modelo reserva** assume quando ela acaba.
- **Equilibrar entre as contas**: cada resposta vai pra conta com mais pra gastar antes da semana recomeçar (a sobra se perde), desde que ela ainda tenha folga nas 5 horas. Ele olha a semana e as 5 horas juntas: sai de uma conta antes de ela encher, se ela não vai zerar a tempo, e espalha as respostas que rodam ao mesmo tempo. Memória e wiki também usam o equilíbrio, mas cedem a vez às respostas. Fica na mesma conta enquanto a diferença é pequena, porque trocar de conta reenvia a conversa inteira. Quando uma bate no limite, a resposta passa pra próxima conta; só quando todas acabam entra o modelo reserva.

**Uso e limites** mostra as janelas de cada conta. Uma conta só é escolhida depois que o Tucano sabe quanto ela tem: ao ligar **Equilibrar entre as contas** ou abrir **Uso e limites**, ele testa cada conta sem dados com uma mensagem mínima (no Codex, sem gastar nada) e mostra o resultado. Se o teste falhar, dá pra **Testar de novo** ali. Com as contas equilibradas, uma barra ao lado do título soma todas elas: a parte colorida é o uso total e a linha verde é o ritmo; **Dá até zerar** quer dizer que, nesse passo, não falta antes de zerar. Na linha de cada conta, "3 respostas agora · aguenta até zerar" quer dizer que ela dá conta até o reset; "novas vão para outra conta" quer dizer que ela vai encher, e "Descansando até 15:40", que está sendo poupada até lá.

Em **Uso e limites**, cada conta tem dois botões:
- **Congelar**: nada que o Tucano faz sozinho usa essa conta (respostas dos agentes, modelo reserva, roteador, memória, títulos, wiki). Serve pra quando outra pessoa precisa dela por um tempo. A última conta em uso não pode ser congelada.
- **Focar nesta**: toda resposta do motor vai pra essa conta enquanto ela tiver algo sobrando, gastando até o limite, mesmo a dos agentes fixos em outra conta. Quando acaba, as outras assumem como de costume; ela volta sozinha assim que tiver de novo. Só uma conta por motor fica em foco.

**Descongelar** e **Parar de focar** desfazem. As respostas que já estão rodando terminam onde estão. Atualizar à mão ainda lê uma conta congelada.

## Quando dá errado
- "Parou no limite": suba o limite do agente ou espere o mês virar.
- A assinatura acabou: a resposta passa pra próxima conta do motor; acabaram todas, os **Modelos reserva**, na ordem (veja **motores**).
