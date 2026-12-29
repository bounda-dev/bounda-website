---
title: Convierte un fallo de producción en un test, sin copiarte la base de datos
description: "El error dice qué falló, no por qué. Qué hace falta para repetirlo en tu máquina, cómo cambiar los datos personales sin perder el fallo, y cómo lo hace Bounda 0.9.0 con un comando."
---

Un cliente cancela un pedido de 60 € y la devolución falla:

```
Error: Refund not allowed for this order
```

El pedido costó 60, el cliente pagó 60 y el código intenta devolver 60. Lo pruebas en tu máquina con
un pedido igual y funciona.

El error dice qué falló, no por qué. El porqué está en lo que le pasó antes a ese pedido, en la base
de datos de producción, junto al correo y la dirección de todos tus clientes.

## Las tres salidas de siempre

- **Copiarte la base de datos.** Desde ese momento, los datos de todos tus clientes están también en
  tu portátil. Si uno pide que lo borres, tu copia no se entera.
- **Anonimizar una copia.** Es mejor, pero alguien tiene que mantener la lista de columnas que se
  cambian. La que se añadió el mes pasado y nadie apuntó se cuela tal cual.
- **Añadir logs y esperar.** Le tiene que volver a pasar a otro cliente.

Y una copia enseña cómo está el pedido **ahora**, no cómo estaba cuando falló. Si alguien lo ha tocado
desde entonces, lo que buscas puede no estar.

## Lo que de verdad hace falta

Para repetir un fallo no necesitas la base de datos. Necesitas lo que leyó el código que falló, tal
como estaba en ese momento. En este caso es un solo pedido, con lo que le pasó:

| | |
|---|---|
| 3 de diciembre | pedido de 60 €, de `ana@example.com` |
| 9 de diciembre | devolución de 20 €: «Ana got a broken cup» |
| 28 de diciembre | pedido cancelado |

Ya se ve. Le habían devuelto 20 € por una taza rota, así que quedaban 40, y el código que cancela
devuelve siempre el total. La pista es la segunda línea, y el error no la menciona.

Para que eso sea un test solo sobra una cosa: Ana.

## Cambiar los datos sin perder el fallo

Lo primero que se te ocurre es poner `"xxx"` en cada campo personal, y así se pierden muchos fallos. El
valor nuevo tiene que cumplir dos cosas:

- **Conservar la forma**: la misma longitud y los mismos signos. Un correo sin `@` falla en otro sitio,
  y un texto que no cabía en una etiqueta ahora cabe.
- **Ser siempre el mismo para el mismo valor.** Si no, dos pedidos del mismo cliente parecen de dos.

Y hay que encontrar las copias: el nombre de Ana también está en el motivo de la devolución.

Todo esto se puede hacer a mano, y para un fallo suelto merece la pena. Bounda lo hace con un comando.

## Con un comando

[Bounda](https://bounda.dev) es el framework de TypeScript que estoy haciendo, y esto es lo principal
de la versión 0.9.0, que sale hoy. Usa event sourcing: en vez de guardar cómo está un pedido, guarda
cada cosa que le pasa, como en la tabla de arriba. Por eso puede volver al momento del fallo. Y como al
definir cada dato indicas si es personal, también sabe qué tiene que cambiar.

En Bounda, la devolución es un fichero que se ejecuta en segundo plano cuando se cancela un pedido. Si
falla, se reintenta. Si se agotan los intentos, el fallo queda guardado con un id, que te da
`bounda dead-letters list`. Con ese id, donde tu app tenga acceso a esa base de datos:

```bash
bounda reproduce 6ddb1fc9-63d2-5c3c-9f3c-073302e6a268 --output tests/refund.test.ts
```

Lo que te llevas a tu máquina son dos archivos: un test, y lo que leyó el código que falló. Lo ejecutas
y sale el mismo error:

```
FAIL  tests/refund.test.ts > order.refundOnOrderCancelled handles OrderCancelled
Error: Refund not allowed for this order
 ❯ app/domain/order/policies/refund-on-order-cancelled.ts:9:30
```

Esto es lo que cambia en el archivo:

| | En producción | En tu test |
|---|---|---|
| Pedido | `ana-ruiz-7`, `ana@example.com`, 60 | `vdv-toxg-5`, `rnd@vncionu.frz`, 60 |
| Devolución | `ana-ruiz-7`, 20, `Ana got a broken cup` | `vdv-toxg-5`, 20, `Xou crw k ugytuv upf` |
| Cancelación | 60 | 60 |

El nombre y el correo de Ana ya no están, y los 20 € siguen ahí. Cambias el código para que devuelva lo
que queda, el test pasa, y se queda en tu repositorio para que no vuelva a ocurrir.

## Lo que no hace

- **No promete que en el archivo no quede nada personal.** Cambia lo que marcaste y las copias que
  reconoce. Un apellido suelto en un campo que marcaste como no personal se queda. Lee el archivo antes
  de subirlo. La [guía](https://docs.bounda.dev/guides/reproducing-a-failure/#what-is-in-the-file) (en inglés)
  dice qué se cambia y qué no.
- **No sabe qué respondió un servicio externo**, como la pasarela de pago, porque Bounda no lo guarda. Si
  el fallo dependía de eso, te lo dice y deja en el test el sitio donde escribir la respuesta.
- **No todo fallo se repite.** Si dependía del valor exacto de un dato cambiado, o de algo que no está
  en ningún evento, te avisa de que no falla igual.
- **Solo guarda lo que falla en segundo plano.** Un error al atender una petición no queda guardado.
- **Hay que decidirlo antes.** Puedes añadir Bounda a una app que ya tienes, pero solo repite los fallos
  de lo que esté escrito con él.

## Pruébalo

Crea un proyecto con Node y SQLite. No hay que instalar nada más:

```bash
npm create bounda@latest my-shop
cd my-shop
```

Añade un fichero con un fallo que depende de un dato personal: una nota de entrega que no cabe en la
etiqueta.

```ts
// app/domain/order/policies/print-label-on-order-placed.ts
import type { Policy } from "./+types/print-label-on-order-placed";

export const handler = async ({ event }: Policy.HandlerArgs) => {
  const note = event.payload.deliveryNote ?? "";
  if (note.length > 20) throw new Error("Label not printed");
};
```

En `src/main.ts`, ponle una nota larga al pedido:

```ts
await app.commands.placeOrder({
  orderId: randomUUID(),
  customerId: "ada",
  total: 42,
  deliveryNote: "Leave it with Ana at number 3",
});
```

Y en `bounda.config.ts`, dentro de `runtime`, quita los reintentos para no esperar:

```ts
policies: { retry: { strategy: "fixed", maxAttempts: 1 } },
```

Ahora haz que falle, busca su id y conviértelo en un test:

```bash
npx bounda generate
npm start
npx bounda dead-letters list
npx bounda reproduce <id> --output tests/label.test.ts
npm test
```

El último comando tiene que fallar con `Label not printed`. Abre `tests/label.json`: la nota es ahora
algo como `Rndvn ci onuf Rzc np tnghjs 2`. No dice nada de Ana, y sigue sin caber.

## También en la 0.9.0

Bounda funciona con Bun 1.5 sin tener Node instalado, y hay arreglos en cómo se borran los datos de una
persona. Si ya lo usas, lee antes de actualizar las
[notas de la versión](https://github.com/bounda-dev/bounda/releases/tag/%40bounda-dev%2Fcore%400.9.0).

Y aunque no uses Bounda, haz la prueba con el último fallo que tuviste en producción: apunta qué datos
leyó el código que falló. Seguramente son muchos menos que los que ibas a copiarte.
