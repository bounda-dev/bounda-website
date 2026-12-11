---
title: Um pull request só precisa testar o que pode piorar
description: O CI do Bounda durava o mesmo que o seu mutation testing. Dividir melhor o trabalho entre shards não o encurtou; deixar de fora de cada pull request o que a mudança só pode melhorar, sim. De 35,5 para 11,8 minutos de mediana.
---

O Bounda roda mutation testing em todo pull request, em cada pacote que o pull request toca. O
Stryker muda o código de propósito, uma pequena mudança de cada vez (um `<` que vira `<=`, uma
condição que vira `true`, um bloco que fica vazio), e roda de novo os testes que cobrem aquela linha.
Se algum falha, o mutante morre. Se todos passam, ele sobrevive: aquele código poderia estar errado e
nenhum teste perceberia. A nota de um pacote, o seu mutation score, é a porcentagem de mutantes que
algum teste detecta. É a melhor forma que eu conheço de saber se os testes pegam mesmo os erros, e não sai de graça:
cada mutante é mais uma rodada dos testes que o cobrem, e o `core`, o pacote central do framework, tem
mais de 45.000.

Durante semanas, o CI de um pull request durou o mesmo que o seu job de mutação. Nos onze dias antes
da mudança de que trata este post, um pull request que tocava o `core` levava 35,5 minutos de
mediana; todo o resto (lint, tipos, build, testes, testes no Windows, docs) terminava em 5,7. Quase
trinta minutos a mais para saber se uma mudança passava, a cada push. Desde essa
mudança, a mediana é de 11,8.

Não cheguei lá de primeira. Primeiro dividi melhor o trabalho, e o pull request não ficou mais curto.
O que o encurtou foi fazer menos: deixar de fora de cada pull request o que a sua mudança não pode
piorar, sem baixar a régua que se exige dele.

## Primeira tentativa: dividir melhor

O Stryker já economiza trabalho por conta própria. No modo incremental, ele guarda num relatório o
resultado de cada mutante, com os testes que o cobrem e os que o matam, e na execução seguinte não
volta a testar os mutantes que não mudaram. Mesmo assim, o job de mutação era a parte mais longa do
CI, e o natural era dividi-lo melhor. Foi o que eu fiz, em quatro passos.

**A ordem dos testes.** O Stryker para cada mutante no primeiro teste que falha, mas o Vitest roda
primeiro os arquivos mais longos: os da aplicação inteira, que cobrem muito e matam pouco. Um
sequencer próprio roda primeiro, quando a rodada para na primeira falha, os arquivos que custaram
menos da última vez. Numa amostra de mutantes do `core`, os testes por mutante caíram de 4,45 para
1,61, com a mesma nota.

**A mutação, junto com todo o resto.** O job de mutação esperava terminar o de lint, tipos e testes,
uns dez minutos. Agora ele começa ao mesmo tempo.

**Shards por tempo previsto.** Um shard é uma fatia dos arquivos de um pacote, num job próprio. Os
arquivos eram divididos por um hash do caminho, e um shard podia levar mais que o triplo de outro do
mesmo pacote. Agora um job de plano lê o último relatório, estima quanto cada mutante vai levar (a
duração medida, ou os testes que ele rodou no ritmo do seu arquivo) e distribui os arquivos do mais
pesado para o mais leve, cada um para o shard mais vazio. Todos os shards partem do mesmo relatório,
e um último job junta o que eles deixam no relatório da execução seguinte.

**O mínimo de shards possível.** O repositório divide vinte runners entre todos os seus pull
requests, e o `core` pegava sempre oito. Agora o plano pega o menor número de shards cujo mais lento
ele prevê que termine em dez minutos.

Nada disso encurtou o pull request. Nos onze dias anteriores à divisão por tempo (de 14 a 25 de
novembro), um pull request que tocava o `core` levava 23,6 minutos de mediana; nos onze seguintes,
35,5. Os shards do `core` caíram de 8 para 6 de mediana, mas o mais lento passou de 13,6 para 27,2
minutos, e 13 execuções foram cortadas no timeout de 60 minutos, quando antes nenhuma tinha sido cortada.

Doze desses treze cortes foram um único shard do `core` com entre 1.124 e 4.296 mutantes para
testar, e na maioria deles aparece a junção de relatórios. Juntar tem suas armadilhas: os ids dos
testes só são únicos dentro de um relatório, então é preciso renumerá-los, e o relatório de um shard
deixa de fora os testes novos que não cobrem nenhum dos seus mutantes. A junção pegava os testes de
cada arquivo de um único shard, e o relatório da `main` chegou a perder 272 testes. Cada execução os
tratava como novos e voltava a testar tudo o que eles cobriam: 3.049 mutantes no pull request que
corrigiu isso. Oito dos doze cortes tinham entre 3.046 e 3.198 para testar.

O outro corte veio de um arquivo que não pode ser dividido: `kernel/app.ts`, uma única função de mais
de 2.000 linhas, enquanto o Stryker só faz mutação nos nós que cabem inteiros no intervalo de linhas
que você passa. Quando o plano previa esse arquivo acima do alvo, ele enchia os outros shards até a
previsão do arquivo, e um deles passou dos 60 minutos. Agora cada shard fica no alvo, exceto o que
leva um único arquivo.

Mas o pull request não só era cortado: ele demorava mais porque testava mais. Cada execução testava
789 mutantes do `core` de mediana antes da divisão por tempo, e 3.110,5 depois. Nenhuma divisão
resolve isso: ela divide o mesmo trabalho.

## O que o Stryker volta a testar

O modo incremental tem um caso que ele sempre volta a testar. Um mutante que sobreviveu é testado de
novo assim que aparece ou muda um teste que o cobre, caso esse teste agora o mate. E essas são as
rodadas mais longas que existem: um mutante que morre para no primeiro teste que falha, mas um que
sobrevive roda todos os testes que o cobrem, até o fim, e um que estourou o tempo gasta o limite
inteiro.

Um pull request comum edita testes, e no `core` há testes que cobrem muito: os que montam a aplicação
inteira passam por boa parte dos mutantes. Então cada pull request voltava a testar os sobreviventes
cobertos pelos testes que ele tocava. Quando preparei a mudança, o `core` tinha 1.345 sobreviventes, e
eles levavam perto da metade do tempo de uma execução completa.

Não sei quanto pesou cada causa naquele salto de 789 para 3.110,5, mas nele estavam os testes que a
junção perdia, os sobreviventes que cada teste editado reabria e um pacote que não parava de crescer.

## A pergunta que um pull request faz

O que um pull request precisa saber não é a nota exata do pacote. É se a sua mudança a piorou.

Um mutante que sobreviveu, diante de um teste novo ou editado, só pode continuar vivo ou morrer. O seu
veredito só pode melhorar. Se o pull request não o testa de novo, a nota que ele calcula é um piso:
nunca mais alta que a exata. E se o piso passa o limiar, a nota exata também passa.

O mesmo vale para um mutante que estourou o tempo, desde que todos os testes que o cobrem continuem
como estavam: o teste que ficou sem tempo continua lá, e morto ou por timeout, a nota é a mesma.

O que pode piorar é outra coisa: o código novo ou alterado, e um mutante morto quando muda o teste que
o matava. É isso que cada pull request testa agora.

## O Stryker não tem essa opção

O Stryker não tem opção para deixar de fora os mutantes que nenhum teste matou. Mas ele reaproveita um
mutante morto enquanto um dos testes que o mataram continuar igual. Então, antes da execução, cada
sobrevivente entra no relatório como morto por todos os testes que o cobriam. Enquanto um deles
continuar sem mudar, o Stryker o reaproveita sem testá-lo, e ao juntar os shards o sobrevivente
recupera o seu veredito. É a máscara:

```ts
// .github/scripts/mutation/mask.ts
const stands = ({ status, coveredBy = [] }: MutantResult): boolean =>
  coveredBy.length > 0 &&
  ((status === "Survived" && mode === "regressions") ||
    (status === "Timeout" && coveredBy.every((test) => unchanged.has(test))));
```

Um truque assim pode quebrar em silêncio no dia em que o Stryker mudar por dentro, então ele tem duas
proteções. Um mutante mascarado carrega um motivo que nenhuma execução do Stryker escreve: se o
Stryker deixasse de copiar o motivo de um resultado reaproveitado, o job do relatório falharia em vez
de contá-los como mortos. E um teste roda o plano, os shards e o relatório sobre o Stryker de
verdade, num pacote pequeno: é ele que falha se uma versão nova mudar o que o Stryker reaproveita.

O limiar também mudou de lugar. Nenhum shard o aplica, porque o relatório de um shard conta como
mortos os mascarados e só conhece os próprios arquivos. Quem o aplica é o job que junta, sobre o
relatório do pacote inteiro, com o mesmo `thresholds.break` de sempre. Os mesmos mutantes, os mesmos
limiares, os mesmos pacotes.

Um sobrevivente com testes novos que ainda não foram rodados contra ele fica marcado assim no
relatório. Alguém tem que testá-lo, e não é o pull request.

## Três modos

- **`regressions`**, em todo pull request e em todo push para a `main`: o que a mudança pode ter
  piorado. A sua nota é um piso.
- **`incremental`**, toda noite na `main`: isso, mais os sobreviventes que os testes do dia podem
  matar. A nota volta a ser exata.
- **`full`**, todo domingo: todos os mutantes de novo, sem reaproveitar nada. Encontra o que um modo
  incremental não vê, como um resultado que ficou velho por uma mudança num helper de testes ou numa
  dependência.

Uma branch que quer a sua nota exata antes da noite a pede à mão:

```bash
gh workflow run mutation.yml --ref <branch> -f mode=incremental
```

O primeiro `full` já encontrou algo: a configuração com que o Stryker roda o `core` não tinha o
timeout de 30 segundos do resto da suíte, e sim os 5 padrão do Vitest, e um teste lento derrubou um
shard antes de testar um único mutante.

O ciclo curto chegou também ao trabalho local. O guia dos agentes que escrevem código no repositório
pedia que rodassem o mutation testing do pacote inteiro antes de cada pull request, e o do `core` leva
mais de uma hora numa máquina. Agora eles testam só os arquivos em que estão mexendo, e o pacote
inteiro fica com o CI.

## O que mudou, em números

Os pull requests que tocavam o `core`, nos onze dias antes do `regressions` (de 26 de novembro a 7 de
dezembro) e nos seus primeiros dias (de 7 a 11 de dezembro). A duração vai de quando o CI começa até
quando termina o seu último job, na primeira tentativa.

| | Antes | Depois |
|---|---:|---:|
| Execuções | 153 | 75 |
| Duração do pull request, mediana | 35,5 min | 11,8 min |
| Duração do pull request, percentil 90 | 61,3 min | 30,6 min |
| Tudo o que não é mutação, mediana | 5,7 min | 6,2 min |
| Shard mais lento do `core`, mediana | 27,2 min | 9,7 min |
| Shards do `core`, mediana | 6 | 2 |
| Minutos de runner do `core`, mediana | 127,3 | 16,7 |
| Mutantes do `core` testados, mediana | 3.110,5 | 257 |
| Execuções com um shard do `core` cortado aos 60 min | 13 | 1 |

Um push para a `main` caiu de 30,1 minutos de mediana para 6,5. Ele parte do relatório do pull
request que ele leva para a `main`, e se esse relatório já cobre a sua árvore, não abre nenhum shard: em 26 dos 31 que
passaram, não testou nem um mutante do `core`.

A cauda continua lá, embora mais curta. Três execuções chegaram perto de uma hora, todas no primeiro
dia. Uma é a do pull request que dividiu `app.ts` em 25 módulos: o plano calculou mal o custo do
código movido, deixou 1.636 mutantes num único shard, e esse shard foi cortado aos 60 minutos, em
96%. As outras duas são de um pull request que renomeava e fundia tipos de evento no `core` e no
`cli`, e ali o lento foi o `cli`. Desde que o plano foi corrigido, no dia seguinte, nenhuma passou de
43 minutos.

O custo de antes não desapareceu: saiu do pull request. O primeiro `full`, em 7 de dezembro, testou
36.919 mutantes do `core` em doze shards: 396 minutos de runner, e o mais lento, `app.ts` sozinho,
52. As três primeiras execuções do `incremental` testaram entre 956 e 1.077 mutantes do `core`, e o
seu shard mais lento levou 29,1, 43,2 e 52,2 minutos. Isso está chegando perto do timeout de 60 minutos, e é
a próxima coisa a olhar. Mas ninguém mais fica esperando por ele.

## O que eu levo disso

Dividir melhor não muda quanto há para fazer. Antes dos minutos de cada shard, olhe quantos mutantes
cada execução testa, e por quê.

E pergunte a cada verificação o que ela precisa concluir. Um pull request precisa saber que não piora
nada; a nota exata pode chegar à noite. Separar as duas perguntas não enfraqueceu nenhuma: o pull
request continua sujeito ao mesmo limiar, com uma nota que nunca fica acima da real.

## Veja

O [workflow de mutação](https://github.com/bounda-dev/bounda/blob/main/.github/workflows/mutation.yml)
(em inglês) explica os três modos no seu cabeçalho, e os scripts do plano, da máscara e da junção
estão em `.github/scripts/mutation/`, com os seus testes. O
[dashboard do Stryker](https://dashboard.stryker-mutator.io/reports/github.com/bounda-dev/bounda/main)
mostra a nota de cada pacote e todos os seus mutantes.

Para experimentar o framework que esses testes vigiam:

```bash
npm create bounda@latest my-app
```
