# call-test

Etapa 1 do teste de ligação: um número de WhatsApp vinculado por QR code **ouve** quem liga?
Atende só os números da lista, toca uma frase, grava e mede. Sem IA, sem enviar mensagens.

## Compilar

```sh
CGO_ENABLED=0 GOOS=linux  GOARCH=amd64 go build -p 4 -o call-test-linux .
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -p 4 -o call-test .
```

A biblioteca é `Kiware-co/meowcaller` no commit `1ae8a162` (ver `go.mod`).

## Comandos

- `call-test pair -dir PASTA`: vincula o chip pelo QR code (`-phone 55DDNUMERO` usa um código
  digitado). Mostra "pronto", espera 30 s e sai.
- `call-test run -dir PASTA -allow lista.txt -greeting frase.wav`: atende. Opções:
  `-max-minutes 5`, `-day-minutes 60`, `-dead-after 15s`.
- `call-test report -dir PASTA`: tabela das ligações.
- `call-test analyze arquivo.wav`: as mesmas medidas de voz num WAV qualquer.

`lista.txt`: um número por linha, com país e DDD (`#` é comentário). Relida a cada ligação.
`frase.wav`: 16 kHz, mono, 16 bits.

Antes de ligar, mande uma mensagem do seu celular para o chip: ajuda o programa a reconhecer o número.

## Comportamento

- Quem liga é identificado pelo número de quem enviou a ligação. Se quem enviou e quem criou a
  ligação não baterem, ou o número não puder ser descoberto, a ligação é recusada.
- Fora da lista, número não identificado ou grupo: não engaja (o outro lado só vê chamando).
- Vídeo: recusado (a biblioteca não atende um convite de vídeo só com áudio).
- Segunda ligação durante outra: recusada como ocupado.
- Convite repetido da mesma ligação que já está em andamento: ignorado, sem recusar.
- Sem áudio por 15 s (fora do mudo, depois que o áudio começou): desliga com `sem_audio`.
- Se nenhum áudio chegar: desliga com `audio_nunca_chegou` 40 s depois do atendimento (ou depois
  do último desmute).
- A frase toca quando o primeiro áudio de quem ligou chega. Se nada chegar, ela não toca
  (`readyDelayMs: -1`).
- A gravação fica na memória e vai para `PASTA/calls/` só no fim da ligação: primeiro o `.json`,
  depois o `.wav`. O aviso de fim para o outro lado tem no máximo 5 s de espera; depois disso o
  programa salva mesmo assim.
- Sai com código 10 quando reiniciar não adianta (desvinculado, sessão substituída, bloqueio,
  versão antiga, erro de configuração, uso incorreto do comando). No systemd:
  `RestartPreventExitStatus=10`.

## Resultado

Cada ligação recebe um veredito no `.json` e na tabela do `report`:

- `ouviu`: ligação de 60 s ou mais, voz (1 s ou mais) em pelo menos 60% dos trechos de 10 s, e
  nenhum buraco de áudio maior que 3 s fora do mudo. Trecho com mais da metade mudo não conta.
- `conferir`: a ligação precisa de um olhar humano, com o motivo na tabela:
  - `ouviu, mas com um buraco de X s sem áudio`: houve uma pausa de mais de 3 s sem áudio (fora do
    mudo). O tamanho da maior pausa fica em `longestHoleSeconds`.
  - `ouviu bem até X s e o áudio parou; a internet caiu?`: a voz estava boa por pelo menos 30 s e o
    áudio parou antes do fim.
- `não ouviu`, com o motivo:
  - `nenhum áudio chegou`;
  - `quase só silêncio na gravação` (10 s ou mais com menos de 1 s de voz);
  - `o áudio parou de chegar e o programa desligou`, ou `o áudio parou X s antes do fim`;
  - `voz em só X de Y trechos de 10 s`.
- `curta demais`: menos de 60 s (`durou X s; são precisos 60`).

Ouça a gravação também: o veredito é uma ajuda, não a prova.

## Servidor

A unidade do systemd que mantém o teste no ar. Os caminhos do `ExecStart` são só exemplo:
ajuste-os para a pasta real.

```ini
[Unit]
Description=call-test: teste de ligação do WhatsApp
StartLimitIntervalSec=1h
StartLimitBurst=3

[Service]
User=calltest
ExecStart=/opt/call-test/call-test run -dir /opt/call-test/teste -allow /opt/call-test/lista.txt -greeting /opt/call-test/frase.wav
Restart=on-failure
RestartSec=10
RestartPreventExitStatus=10
Nice=-5
CPUWeight=900
MemoryMax=600M
KillSignal=SIGTERM
TimeoutStopSec=30
```

- `Restart=on-failure` e `RestartSec=10`: reinicia 10 s depois de uma falha.
- `StartLimitIntervalSec=1h` e `StartLimitBurst=3`: três falhas em uma hora param de reiniciar, para
  não ficar em loop.
- `RestartPreventExitStatus=10`: os problemas que reiniciar não resolve (ver acima) não reiniciam.
- `Nice=-5`, `CPUWeight=900`: prioridade maior para a ligação do que para outros processos.
- `MemoryMax=600M`: limite de memória; a gravação fica na memória até o fim da ligação.
- `KillSignal=SIGTERM` e `TimeoutStopSec=30`: ao parar, o programa encerra a ligação, salva a
  gravação e sai; 30 s é o tempo que o systemd espera antes de forçar.
- `User=calltest`: roda com uma conta própria, sem privilégios.
