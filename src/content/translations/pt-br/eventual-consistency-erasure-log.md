---
title: Consistência eventual não consegue provar que você esqueceu alguém
description: Um log de apagamentos num armazenamento com consistência eventual não distingue uma entrada ainda não visível de uma que não existe. Por que o Bounda removeu seu registro de esquecimentos no Workers KV, e quanto custa o que o substitui.
tryIt:
  label: Esqueça um comprador na demo
---

Você mantém uma lista das pessoas cujos dados apagou. Pode ser a lista de supressão que sua
ferramenta de e-mails consulta, a trilha de auditoria que um regulador pode pedir ou a lista que uma
restauração aplica de novo para que um backup não traga ninguém de volta. E você a guarda em algum
lugar barato, global e sempre no ar: um armazenamento chave-valor na edge, um bucket replicado entre
regiões, um cache na frente de uma tabela.

A pergunta deste post é esta. Quando um leitor procura uma entrada e não a encontra, ele consegue
distinguir uma entrada que não está lá de uma que ainda não está visível? Num armazenamento com
consistência eventual, não consegue. Para a maioria dos dados, é uma troca justa. Para um log de
apagamentos, distinguir as duas é o trabalho inteiro.

O Bounda manteve seu registro de esquecimentos na Cloudflare, no Workers KV, por três semanas e
meia. Agora eu o removi, e o único registro que o Bounda oferece na Cloudflare é um Durable Object. Se você usa event sourcing, isso pode soar como ir contra a consistência eventual que o
paradigma aceita. Não é, e uma seção deste post explica por quê.

## O que um registro de esquecimentos faz

O Bounda esquece uma pessoa apagando a chave dela; o
[post sobre o direito ao esquecimento](/pt-br/blog/right-to-be-forgotten-event-sourcing/) conta a
história inteira. A chave vive no banco de dados, junto dos eventos. Então um backup feito antes do
esquecimento contém a chave, e restaurá-lo traz a pessoa de volta, legível, como se o pedido nunca
tivesse chegado.

O registro de esquecimentos é o que impede isso. É uma lista, mantida fora do banco de dados, de
cada esquecimento: o id da pessoa, o id do evento e um horário. Todo app Bounda que declara dados
pessoais precisa ter um, e ele é sempre estrito: o registro recebe cada esquecimento antes que o
banco de dados o confirme, e se o registro não o recebe, nada é esquecido. Quando o app inicia, ou
descobre que seu banco de dados foi restaurado, ele lê o registro a partir de onde parou e esquece
de novo quem a cópia restaurada tiver trazido de volta.

```
forget("c-42")
  1. the ledger takes the entry          ledger: c-42
  2. the database deletes the key        database: no key for c-42

restore a backup taken before step 1     database: c-42 readable again

start
  3. read the ledger past the cursor     ledger: c-42
  4. forget c-42 again                   database: no key for c-42
```

Isso só funciona se o registro não fizer parte do que você restaura. Um registro no mesmo banco de
dados volta no tempo junto com ele, e esquece o que deveria lembrar. Ele precisa viver onde a
restauração não chega.

## Por que o KV veio primeiro

Na Cloudflare, cada tenant de um app Bounda é um Durable Object com seu próprio SQLite, e a
Cloudflare pode restaurar esse SQLite para qualquer momento dos últimos 30 dias. Então o registro
precisava viver fora do objeto do tenant. Quando o registro foi lançado, o Workers KV era o
armazenamento que já existia fora dele: um namespace e um binding, sem outra classe para implantar.

A alternativa veio depois, e por outro motivo: jurisdição. Um Durable Object pode ser fixado na UE e
verificado de dentro, e um namespace do KV não pode ser verificado a partir do seu binding. Assim
nasceu o keeper, um segundo Durable Object, um por tenant, que guarda no seu próprio SQLite os dados
da chave do tenant e o seu registro de esquecimentos. Apps fixados numa jurisdição tinham de usá-lo.
O KV ficou para o resto.

## O minuto que ninguém prometeu

O registro no KV lia suas entradas listando chaves. Um leitor que listou até certo ponto não pode
simplesmente continuar dali na próxima vez, porque uma entrada escrita um instante antes talvez ainda
não apareça na lista. Então o registro no KV declarava um atraso, `KV_LIST_DELAY_MS`, sessenta
segundos, e o app lia o registro mais uma vez depois dele. A suposição: tudo o que o KV aceita
aparece na lista em até um minuto.

Endurecer tudo o que diz respeito à GDPR obrigou a perguntar de onde vem cada número assim. A
própria página [How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/) (em
inglês) da Cloudflare diz que uma escrita pode levar “up to 60 seconds or more” para ficar visível
em outros locais. No local onde foi feita, costuma ficar visível na hora, e a mesma página diz que
isso não é garantido. Ao ler uma chave,
[`get`](https://developers.cloudflare.com/kv/api/read-key-value-pairs/) (em inglês) pode devolver
valores desatualizados, e uma busca que não encontra a chave também fica em cache.
[Listar](https://developers.cloudflare.com/kv/api/list-keys/) (em inglês) tem o mesmo atraso, e
nenhuma opção para pedir uma resposta mais recente. As páginas de leitura e de listagem falam em até 60 segundos, ou o `cacheTtl` que você definir; a primeira acrescenta “or more”. E a
primeira página encerra a discussão sozinha: se você precisa de consistência mais forte, ela indica
os Durable Objects.

Nada disso é um defeito do KV. Ele tem consistência eventual por design, e é isso que o torna rápido
em todo lugar. O minuto era meu. Era uma leitura razoável de “up to 60 seconds”, e não era uma
garantia.

## Ainda não visível, ou inexistente?

O primeiro instinto é ler mais para trás: manter o cursor dez minutos atrás, ou um dia. Isso encolhe
o buraco para as escritas mais lentas que a janela, e nunca o fecha, porque nada diz qual tamanho a
janela precisa ter. Reler o registro inteiro a cada passada aplicaria a entrada quando ela
finalmente aparecesse, mas até lá a pessoa pode ser lida, e nada avisa que é preciso esperar.

O segundo é encontrar no KV um caminho consistente. Toda forma de perguntar ao KV se uma entrada
existe é uma leitura do KV, com o mesmo atraso:

- **Listar o prefixo.** A entrada pode ainda não aparecer.
- **Ler a chave da entrada,** se você a conhece. A resposta pode estar desatualizada, e o “não
  encontrada” também fica em cache.
- **Manter uma chave de topo** que aponte para a última entrada. Escrevê-la é mais uma escrita no
  KV; lê-la, mais uma leitura.
- **Encadear as entradas,** cada uma apontando para a anterior. Você pode percorrê-las para trás a
  partir da mais nova que enxerga, mas nunca além dela.

Em todos os caminhos, uma entrada que o KV confirmou e que nenhum leitor vê ainda é indistinguível
da ausência de entrada. Num cache, isso custa um miss. Num log de apagamentos, não haver entrada
significa que a pessoa nunca foi esquecida, e a restauração a deixa legível.

Para distinguir as duas, é preciso algo que saiba, com consistência forte, que a entrada existe: um
contador, um cursor ou um índice escrito no mesmo passo que a entrada. Na Cloudflare há dois
candidatos. Um é o próprio objeto do tenant, e é exatamente isso que a restauração desfaz: uma marca
guardada ali é desfeita junto com todo o resto, e uma marca escrita antes no KV é só mais um put que
ninguém viu ainda. O outro é outro Durable Object, que é o keeper. Um índice das entradas do KV no
keeper seria seguro, e seria o registro do keeper com cópias no KV por cima: mais custo e mais peças
para a mesma garantia.

Tornar seguro o registro no KV significa que ele deixa de ser um registro no KV.

## O event sourcing já traça essa linha

Se você usa event sourcing, isso pode incomodar. O paradigma convive com a consistência eventual:
os read models ficam atrás dos eventos, e isso é aceito. Por que aqui não?

Porque o event sourcing nunca a aceita em todo lugar. Ele traça uma linha:

- **O que precisa valer, contra um estado consistente.** O estado de um agregado também é uma
  projeção do seu stream, mas o fold dele é feito no momento da decisão, e a escrita é recusada se o
  stream mudou nesse meio-tempo. As regras que não podem ser quebradas, como um assento não ser
  vendido duas vezes, são verificadas ali.
- **O resto, contra read models.** Um read model pode estar atrasado, e com ele se decidem muitas
  coisas: quais assentos mostrar, para quem mandar um lembrete. Se ele está atrasado, custa uma nova
  tentativa ou uma espera: o comando recusa o que já não vale, e o read model se atualiza.

Por baixo há uma regra: uma leitura atrasada serve para decidir desde que algo consistente verifique
essa decisão de novo. O read model informa; o agregado garante.

O registro de esquecimentos não tem nada por trás. Quando o app inicia depois de uma restauração,
ele lê o registro e conclui que não sobrou ninguém para esquecer de novo, e ninguém revisa essa
conclusão depois. É uma decisão tomada a partir de uma ausência, sem um agregado que a respalde. Por
isso o registro precisa do mesmo que o event store: armazenamento consistente.

O resto do esquecimento pode continuar eventual. Os read models que projetam
`PersonalDataForgotten` podem ficar atrasados, e a policy que avisa o provedor de e-mails pode tentar
de novo. O que precisa da garantia é o que decide: apagar a chave, na mesma transação que o evento, e
a testemunha de que isso aconteceu, no registro.

## Por que o keeper fecha o buraco

O armazenamento de um Durable Object é transacional e fortemente consistente. Quando o keeper
responde que recebeu uma entrada, a entrada está confirmada, e toda leitura depois dessa resposta a
vê. Não existe um “ainda não visível” para esperar passar.

Dois detalhes fazem com que isso resista a uma restauração, e não só a um dia bom.

**A ordem.** Cada escrita reserva onde cai na mesma transação que escreve a entrada, depois de todas
as que já estão lá. Um leitor que leu até um ponto nunca encontra depois uma entrada abaixo dele. O
cursor fica onde o leitor parou, sem atraso a acrescentar.

**A barreira.** Um tenant congelado ou esquecido tem uma barreira no keeper, e toda escrita a
verifica primeiro, na sua própria transação. Uma escrita é confirmada antes que a barreira seja
levantada ou é recusada depois, sem escrever nada. Com o KV, um put ainda a caminho quando um tenant
era esquecido podia cair depois que o registro dele fosse esvaziado, e foi preciso acrescentar uma
varredura no cron do Worker para encontrar essas chegadas atrasadas. No keeper nada chega atrasado,
então não há nada para varrer.

Na configuração, o registro é uma linha, e é o que o `npm create bounda` escreve para a Cloudflare:

```ts
// bounda.config.ts
import { cloudflare, durableObjectForgetLedger, durableObjectTenantKeys } from "@bounda-dev/cloudflare";
import { defineConfig, masterKey } from "@bounda-dev/core/config";

const storage = cloudflare({ jurisdiction: "eu" });

export default defineConfig({
  storage,
  runtime: {
    personalData: {
      keyWrapper: masterKey({ from: "BOUNDA_MASTER_KEY", location: "eu" }),
      tenantKeys: durableObjectTenantKeys({ storage }),
      forgetLedger: { store: durableObjectForgetLedger({ storage }) },
    },
  },
});
```

## O que custa

O keeper não sai de graça, e o maior custo não é dinheiro.

- **Uma classe a mais.** O Worker exporta um Durable Object `Keeper` e o vincula como `KEEPER`, com
  sua própria migração de SQLite. O template faz isso; um app existente precisa acrescentá-lo.
- **Disponibilidade.** Um registro estrito está no caminho crítico. Se o keeper não puder ser
  alcançado, `forget` falha com `FORGET_LEDGER_UNAVAILABLE` sem ter mudado nada, então tentar de novo
  é seguro. E o app não inicia: `FORGET_LEDGER_UNRECONCILED`, porque senão uma cópia restaurada
  poderia servir os dados de alguém que ela deveria ter esquecido.

Esse segundo custo é uma mudança de posição. Quando o registro foi lançado, um registro inacessível
não impedia o app de iniciar: julguei que um app que se recusa a iniciar era pior que um esquecimento
aplicado um pouco tarde. Depois inverti isso, e remover o KV decorre do mesmo raciocínio.

Um apagamento precisa de uma garantia, não de uma probabilidade. “Visível em até um minuto, quase
sempre” é uma boa promessa para uma feature flag e uma promessa fraca para “esquecemos você”. Um
esquecimento que falha faz barulho: quem chamou recebe um erro e tenta de novo. Um esquecimento que
a restauração não viu é silencioso: ninguém descobre até alguém ler os dados dessa pessoa.

## Fora da Cloudflare

O keeper é da Cloudflare, mas o problema não. No Node, os templates do Bounda guardam o registro em
um arquivo SQLite próprio ou num banco de dados PostgreSQL próprio, e os dois leem o que acabou de ser
escrito: não existe um “ainda não visível”. O buraco volta, em qualquer runtime, assim que o
registro é lido de algo eventual:

- **Uma réplica do PostgreSQL.** A replicação é assíncrona por padrão: uma transação confirmada no
  primário pode ainda não estar visível na réplica.
- **DynamoDB.** As leituras são eventualmente consistentes, a menos que você peça `ConsistentRead`,
  e as de um índice secundário global sempre são.
- **Um bucket do S3 replicado em outra região.** Dentro de uma região, o S3 lê o que você acabou de
  escrever. A cópia em outra região chega de forma assíncrona e, sem Replication Time Control, sem
  prazo garantido.

A pergunta é a mesma para todos: quando você não encontra a entrada, quem garante que ela não
existe? E a resposta também: a testemunha de um apagamento vai num armazenamento consistente, e fora
do que você restaura.

## Quando subir o nível remove uma funcionalidade

Quase todo endurecimento acrescenta algo: uma verificação, uma nova tentativa, um teste. Desta vez o
resultado foi uma remoção. Semanas foram gastas para tornar confiável o registro no KV, com marcas,
cursores, um modelo de restaurações que simula o atraso e uma varredura para os puts que chegam
atrasados, e a conclusão foi que o armazenamento não conseguia cumprir a promessa, fosse o que fosse
construído por cima. Fique com o que você consegue provar. Remova o que não consegue.

Se o seu log de apagamentos ou de auditoria vive num armazenamento com consistência eventual, faça a
ele a mesma pergunta: quando um leitor não encontra uma entrada, como ele sabe que ela não existe? Se
a resposta for “já passou tempo suficiente”, anote quem prometeu a você quanto tempo.

## Veja acontecer

A [demo](https://demo.bounda.dev/?scene=forget) roda na Cloudflare, com um Durable Object por
visitante. Compre um assento e abra a cena **Forget me** (me esqueça): seu e-mail some de todos os
eventos da fita, por mais antigos que sejam, e o stream mantém todas as posições.

Para começar um app com o keeper já configurado:

```bash
npm create bounda@latest my-app -- --runtime cloudflare
```

O [guia de dados pessoais](https://docs.bounda.dev/guides/personal-data/#the-forget-ledger) (em
inglês) explica onde guardar o registro em cada runtime.
