---
title: Transforme uma falha de produção em um teste, sem copiar o banco de dados
description: "O erro diz o que falhou, não por quê. O que é preciso para repeti-lo na sua máquina, como trocar os dados pessoais sem perder a falha, e como o Bounda 0.9.0 faz isso com um comando."
---

Um cliente cancela um pedido de 60 € e o reembolso falha:

```
Error: Refund not allowed for this order
```

O pedido custou 60, o cliente pagou 60 e o código tenta reembolsar 60. Você testa na sua máquina com um
pedido igual, e funciona.

O erro diz o que falhou, não por quê. O porquê está no que aconteceu antes com esse pedido, no banco de
dados de produção, ao lado do e-mail e do endereço de todos os seus clientes.

## As três saídas de sempre

- **Copiar o banco de dados.** A partir desse momento, os dados de todos os seus clientes também estão no
  seu notebook. Se um deles pedir para você apagar os dados dele, a sua cópia não fica sabendo.
- **Anonimizar uma cópia.** É melhor, mas alguém precisa manter a lista de colunas que são trocadas. A que
  foi adicionada no mês passado e ninguém anotou passa do jeito que está.
- **Adicionar logs e esperar.** Tem que acontecer de novo, com outro cliente.

E uma cópia mostra como o pedido está **agora**, não como estava quando falhou. Se alguém mexeu nele desde
então, o que você procura pode não estar mais lá.

## O que realmente é preciso

Para repetir uma falha, você não precisa do banco de dados. Precisa do que o código que falhou leu, como
estava naquele momento. Neste caso é um único pedido, com o que aconteceu com ele:

| | |
|---|---|
| 3 de dezembro | pedido de 60 €, de `ana@example.com` |
| 9 de dezembro | reembolso de 20 €: “Ana got a broken cup” |
| 28 de dezembro | pedido cancelado |

Agora dá para ver. Ela já tinha recebido 20 € de volta por uma xícara quebrada, então restavam 40, e o
código que cancela sempre reembolsa o total. A pista é a segunda linha, e o erro não a menciona.

Para que isso vire um teste, só há uma coisa sobrando: a Ana.

## Trocar os dados sem perder a falha

A primeira ideia é colocar `"xxx"` em cada campo pessoal, e assim muitas falhas se perdem. O valor novo
precisa cumprir duas coisas:

- **Manter a forma**: o mesmo comprimento e os mesmos sinais. Um e-mail sem `@` falha em outro lugar, e um
  texto que não cabia em uma etiqueta agora cabe.
- **Ser sempre o mesmo para o mesmo valor.** Senão, dois pedidos do mesmo cliente parecem ser de dois clientes diferentes.

E é preciso encontrar as cópias: o nome da Ana também está no motivo do reembolso.

Tudo isso pode ser feito à mão, e para uma falha isolada vale a pena. O Bounda faz isso com um comando.

## Com um comando

O [Bounda](https://bounda.dev) é o framework de TypeScript que estou fazendo, e isto é o principal da
versão 0.9.0, que sai hoje. Ele usa event sourcing: em vez de guardar como um pedido está, guarda cada
coisa que acontece com ele, como na tabela acima. Por isso consegue voltar ao momento da falha. E como você
indica se cada dado é pessoal ao defini-lo, ele também sabe o que precisa trocar.

No Bounda, o reembolso é um arquivo que roda em segundo plano quando um pedido é cancelado. Se falha, é
tentado de novo. Se as tentativas se esgotam, a falha fica guardada com um id, que
`bounda dead-letters list` mostra. Com esse id, onde o seu app tiver acesso a esse banco de dados:

```bash
bounda reproduce 6ddb1fc9-63d2-5c3c-9f3c-073302e6a268 --output tests/refund.test.ts
```

O que você leva para a sua máquina são dois arquivos: um teste, e o que o código que falhou leu. Você roda o
teste e aparece o mesmo erro:

```
FAIL  tests/refund.test.ts > order.refundOnOrderCancelled handles OrderCancelled
Error: Refund not allowed for this order
 ❯ app/domain/order/policies/refund-on-order-cancelled.ts:9:30
```

Isto é o que muda no arquivo:

| | Em produção | No seu teste |
|---|---|---|
| Pedido | `ana-ruiz-7`, `ana@example.com`, 60 | `vdv-toxg-5`, `rnd@vncionu.frz`, 60 |
| Reembolso | `ana-ruiz-7`, 20, `Ana got a broken cup` | `vdv-toxg-5`, 20, `Xou crw k ugytuv upf` |
| Cancelamento | 60 | 60 |

O nome e o e-mail da Ana não estão mais lá, e os 20 € continuam. Você muda o código para reembolsar o
que resta, o teste passa, e ele fica no seu repositório para que isso não volte a acontecer.

## O que ele não faz

- **Não promete que não reste nada pessoal no arquivo.** Troca o que você marcou e as cópias que
  reconhece. Um sobrenome solto em um campo que você marcou como não pessoal fica. Leia o arquivo antes de
  fazer o commit. O [guia](https://docs.bounda.dev/guides/reproducing-a-failure/#what-is-in-the-file)
  (em inglês) diz o que é trocado e o que não é.
- **Não sabe o que um serviço externo respondeu**, como o provedor de pagamento, porque o Bounda não guarda
  isso. Se a falha dependia dessa resposta, ele avisa e deixa no teste o lugar onde escrevê-la.
- **Nem toda falha se repete.** Se dependia do valor exato de um dado trocado, ou de algo que não está em
  nenhum evento, ele avisa que não falha igual.
- **Só guarda o que falha em segundo plano.** Um erro ao atender uma requisição não fica guardado.
- **É preciso decidir antes.** Você pode adicionar o Bounda a um app que você já tem, mas ele só repete as
  falhas do que estiver escrito com ele.

## Experimente

Crie um projeto com Node e SQLite. Não é preciso instalar mais nada:

```bash
npm create bounda@latest my-shop
cd my-shop
```

Adicione um arquivo com uma falha que depende de um dado pessoal: uma nota de entrega que não cabe na
etiqueta.

```ts
// app/domain/order/policies/print-label-on-order-placed.ts
import type { Policy } from "./+types/print-label-on-order-placed";

export const handler = async ({ event }: Policy.HandlerArgs) => {
  const note = event.payload.deliveryNote ?? "";
  if (note.length > 20) throw new Error("Label not printed");
};
```

Em `src/main.ts`, coloque uma nota longa no pedido:

```ts
await app.commands.placeOrder({
  orderId: randomUUID(),
  customerId: "ada",
  total: 42,
  deliveryNote: "Leave it with Ana at number 3",
});
```

E em `bounda.config.ts`, dentro de `runtime`, tire as novas tentativas para não esperar:

```ts
policies: { retry: { strategy: "fixed", maxAttempts: 1 } },
```

Agora faça falhar, encontre o id e transforme a falha em um teste:

```bash
npx bounda generate
npm start
npx bounda dead-letters list
npx bounda reproduce <id> --output tests/label.test.ts
npm test
```

O último comando precisa falhar com `Label not printed`. Abra `tests/label.json`: a nota agora é algo como
`Rndvn ci onuf Rzc np tnghjs 2`. Não diz nada sobre a Ana, e continua sem caber.

## Também na 0.9.0

O Bounda funciona com o Bun 1.5 sem ter o Node instalado, e há correções na forma como os dados de uma
pessoa são apagados. Se você já o usa, leia as
[release notes](https://github.com/bounda-dev/bounda/releases/tag/%40bounda-dev%2Fcore%400.9.0) (em inglês)
antes de atualizar.

E mesmo que você não use o Bounda, faça o teste com a última falha que teve em produção: anote que dados o
código que falhou leu. Provavelmente são muito menos do que os que você ia copiar.
