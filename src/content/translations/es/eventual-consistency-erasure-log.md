---
title: La consistencia eventual no puede demostrar que olvidaste a alguien
description: Un log de borrados sobre almacenamiento con consistencia eventual no distingue una entrada que aún no se ve de una que no existe. Por qué Bounda quitó su registro de olvidos en Workers KV, y qué cuesta lo que lo sustituye.
tryIt:
  label: Olvida a un comprador en la demo
---

Guardas una lista de las personas cuyos datos borraste. Puede ser la lista de supresión que consulta
tu herramienta de emails, el registro de auditoría que te puede pedir un regulador o la lista que
vuelve a aplicar una restauración para que un backup no traiga a nadie de vuelta. Y la guardas en
algún sitio barato, global y siempre disponible: un almacén clave-valor en el edge, un bucket
replicado entre regiones, una caché delante de una tabla.

La pregunta de este post es esta. Cuando un lector busca una entrada y no la encuentra, ¿puede
distinguir una entrada que no está de una que todavía no se ve? Sobre almacenamiento con
consistencia eventual, no puede. Para casi todos los datos es un buen trato. Para un log de borrados,
distinguirlas es todo su trabajo.

Bounda guardó su registro de olvidos en Cloudflare, en Workers KV, durante tres semanas y media.
Ahora lo he quitado, y el único registro que Bounda ofrece en Cloudflare es un Durable Object. Si usas event sourcing, puede sonar a ir contra la consistencia eventual que el
paradigma da por buena. No lo es, y una sección de este post explica por qué.

## Qué hace un registro de olvidos

Bounda olvida a una persona borrando su clave; el
[post sobre el derecho al olvido](/es/blog/right-to-be-forgotten-event-sourcing/) cuenta la historia
entera. La clave vive en la base de datos, junto a los eventos. Así que un backup hecho antes del
olvido contiene la clave, y restaurarlo trae a la persona de vuelta, legible, como si la petición no
hubiera llegado nunca.

El registro de olvidos es lo que lo impide. Es una lista, guardada fuera de la base de datos, de
cada olvido: el id de la persona, el id del evento y una hora. Toda app de Bounda que declara datos
personales tiene que tener uno, y siempre es estricto: el registro recibe cada olvido antes de que
la base de datos lo confirme, y si el registro no lo recibe, no se olvida nada. Cuando la app
arranca, o descubre que su base de datos se restauró, lee el registro desde donde lo dejó y vuelve a
olvidar a quien la copia restaurada haya traído de vuelta.

```
forget("c-42")
  1. the ledger takes the entry          ledger: c-42
  2. the database deletes the key        database: no key for c-42

restore a backup taken before step 1     database: c-42 readable again

start
  3. read the ledger past the cursor     ledger: c-42
  4. forget c-42 again                   database: no key for c-42
```

Eso solo funciona si el registro no forma parte de lo que restauras. Un registro en la misma base de
datos vuelve atrás en el tiempo con ella, y olvida lo que debía recordar. Tiene que vivir donde la
restauración no llega.

## Por qué KV fue lo primero

En Cloudflare, cada tenant de una app de Bounda es un Durable Object con su propio SQLite, y
Cloudflare puede restaurar ese SQLite a cualquier momento de los últimos 30 días. Así que el registro
tenía que vivir fuera del objeto del tenant. Cuando salió el registro, Workers KV era el almacén que
ya existía fuera de él: un namespace y un binding, sin otra clase que desplegar.

La alternativa llegó después, y por otro motivo: la jurisdicción. Un Durable Object se puede fijar a
la UE y comprobarse desde dentro, y un namespace de KV no se puede comprobar desde su binding. Así
nació el keeper, un segundo Durable Object, uno por tenant, que guarda en su propio SQLite el
registro de claves del tenant y su registro de olvidos. Las apps fijadas a una jurisdicción tenían
que usarlo. KV se quedó para el resto.

## El minuto que nadie prometió

El registro en KV leía sus entradas listando claves. Un lector que ha listado hasta cierto punto no
puede seguir desde ahí sin más la próxima vez, porque una entrada escrita un momento antes puede no
aparecer todavía en la lista. Así que el registro en KV declaraba un retraso, `KV_LIST_DELAY_MS`,
sesenta segundos, y la app volvía a leer el registro pasado ese tiempo. La suposición: todo lo que KV
acepta aparece en la lista en menos de un minuto.

Endurecer todo lo relativo al RGPD obligó a preguntar de dónde sale cada número así. La propia
página [How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/) (en inglés) de
Cloudflare dice que una escritura puede tardar "up to 60 seconds or more" en verse en otras
ubicaciones. En la ubicación donde se hizo suele verse al momento, y la misma página dice que eso no
está garantizado. Al leer una clave,
[`get`](https://developers.cloudflare.com/kv/api/read-key-value-pairs/) (en inglés) puede devolver
valores obsoletos, y una búsqueda que no encuentra la clave también se cachea.
[Listar](https://developers.cloudflare.com/kv/api/list-keys/) (en inglés) tiene el mismo retraso, y
ninguna opción para pedir una respuesta más fresca. Las páginas de leer y listar hablan de hasta 60 segundos, o el `cacheTtl` que fijes; la primera añade "or more". Y la
primera página zanja la discusión ella sola: si necesitas una consistencia más fuerte, te remite a
los Durable Objects.

Nada de esto es un defecto de KV. Tiene consistencia eventual por diseño, y eso es lo que lo hace
rápido en todas partes. El minuto era mío. Era una lectura razonable de "up to 60 seconds", y no era
una garantía.

## ¿Todavía no se ve, o no está?

El primer instinto es leer más hacia atrás: mantener el cursor diez minutos por detrás, o un día.
Eso encoge el agujero a las escrituras que tardan más que la ventana, y no lo cierra nunca, porque
nada dice lo grande que tiene que ser la ventana. Releer el registro entero en cada pasada aplicaría
la entrada cuando por fin aparezca, pero hasta entonces la persona se puede leer, y nada avisa de que
hay que esperar.

El segundo es buscar en KV un camino consistente. Toda manera de preguntarle a KV si existe una
entrada es una lectura de KV, con el mismo retraso:

- **Listar el prefijo.** Puede que la entrada aún no aparezca.
- **Leer la clave de la entrada,** si la conoces. La respuesta puede estar obsoleta, y el "no
  encontrada" también se cachea.
- **Mantener una clave de cabecera** que apunte a la última entrada. Escribirla es una escritura más
  en KV; leerla, una lectura más.
- **Encadenar las entradas,** cada una apuntando a la anterior. Puedes recorrerlas hacia atrás desde
  la más nueva que ves, pero nunca más allá de ella.

En todos los caminos, una entrada que KV ha confirmado y que ningún lector ve todavía no se distingue
de que no haya entrada. En una caché, eso cuesta un fallo. En un log de borrados, que no haya entrada
significa que a la persona nunca se la olvidó, y la restauración la deja legible.

Para distinguir las dos hace falta algo que sepa, con consistencia fuerte, que la entrada existe: un
contador, un cursor o un índice escrito en el mismo paso que la entrada. En Cloudflare hay dos
candidatos. Uno es el propio objeto del tenant, y eso es justo lo que la restauración echa atrás:
una marca guardada ahí se deshace con todo lo demás, y una marca escrita antes en KV es solo un put
más que nadie ha visto todavía. El otro es otro Durable Object, que es el keeper. Un índice de las
entradas de KV en el keeper sería seguro, y sería el registro del keeper con copias en KV encima:
más coste y más piezas para la misma garantía.

Hacer seguro el registro en KV significa que deja de ser un registro en KV.

## El event sourcing ya traza esta línea

Si usas event sourcing, quizá esto te chirríe. El paradigma convive con la consistencia eventual:
los read models van por detrás de los eventos, y se acepta. ¿Por qué aquí no?

Porque el event sourcing nunca la acepta en todas partes. Traza una línea:

- **Lo que tiene que cumplirse, contra un estado consistente.** El estado de un agregado también es
  una proyección de su stream, pero se pliega en el momento de decidir, y la escritura se rechaza si
  el stream cambió entretanto. Las reglas que no se pueden romper, como que un asiento no se vende
  dos veces, se comprueban ahí.
- **Lo demás, contra read models.** Un read model puede ir por detrás, y con él se deciden muchas
  cosas: qué asientos enseñar, a quién mandar un recordatorio. Si está atrasado, cuesta un reintento
  o una espera: el comando rechaza lo que ya no vale y el read model se pone al día.

Debajo hay una regla: una lectura atrasada vale para decidir mientras algo consistente vuelva a
comprobar la decisión. El read model informa; el agregado garantiza.

El registro de olvidos no tiene nada detrás. Cuando la app arranca tras una restauración, lee el
registro y concluye que no queda nadie a quien volver a olvidar, y nadie revisa esa conclusión
después. Es una decisión tomada a partir de una ausencia, sin un agregado que la respalde. Por eso
el registro necesita lo mismo que el event store: almacenamiento consistente.

El resto del olvido puede seguir siendo eventual. Los read models que proyectan
`PersonalDataForgotten` pueden ir por detrás, y la policy que avisa al proveedor de emails puede
reintentar. Lo que necesita la garantía es lo que decide: el borrado de la clave, en la misma
transacción que el evento, y el testigo de que ocurrió, en el registro.

## Por qué el keeper lo cierra

El almacenamiento de un Durable Object es transaccional y fuertemente consistente. Cuando el keeper
responde que ha recibido una entrada, la entrada está confirmada, y toda lectura posterior a esa
respuesta la ve. No hay un "todavía no se ve" que esperar.

Dos detalles hacen que aguante una restauración, y no solo un buen día.

**El orden.** Cada escritura reserva dónde aterriza en la misma transacción que escribe la entrada,
después de todas las que ya hay. Un lector que ha leído hasta un punto nunca encuentra después una
entrada por debajo de él. El cursor se queda donde el lector paró, sin retraso que añadir.

**La barrera.** Un tenant congelado u olvidado tiene una barrera en el keeper, y cada escritura la
comprueba primero, en su propia transacción. Una escritura se confirma antes de que se levante la
barrera o se rechaza después, sin escribir nada. Con KV, un put todavía en camino cuando se olvidaba
a un tenant podía aterrizar después de vaciar su registro, y hubo que añadir un barrido en el cron
del Worker para encontrar esas llegadas tardías. En el keeper nada aterriza tarde, así que no hay
nada que barrer.

En la configuración, el registro es una línea, y es lo que escribe `npm create bounda` para
Cloudflare:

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

## Lo que cuesta

El keeper no sale gratis, y el coste más grande no es dinero.

- **Una clase más.** El Worker exporta un Durable Object `Keeper` y lo enlaza como `KEEPER`, con su
  propia migración de SQLite. La plantilla lo hace; una app existente tiene que añadirlo.
- **Disponibilidad.** Un registro estricto está en el camino crítico. Si no se puede llegar al
  keeper, `forget` falla con `FORGET_LEDGER_UNAVAILABLE` sin haber cambiado nada, así que volver a
  intentarlo es seguro. Y la app no arranca: `FORGET_LEDGER_UNRECONCILED`, porque si no una copia
  restaurada podría servir los datos de alguien a quien debería haber olvidado.

Ese segundo coste es una marcha atrás. Cuando salió el registro, uno inalcanzable no impedía el
arranque: juzgué que una app que se niega a arrancar era peor que un olvido aplicado un poco tarde.
Después le di la vuelta, y quitar KV sale del mismo razonamiento.

Un borrado necesita una garantía, no una probabilidad. "Visible en menos de un minuto, casi siempre"
es una buena promesa para un feature flag y una mala para "te hemos olvidado". Un olvido que falla
hace ruido: quien llama recibe un error y lo vuelve a intentar. Un olvido que la restauración no vio
es silencioso: nadie se entera hasta que alguien lee los datos de esa persona.

## Fuera de Cloudflare

El keeper es de Cloudflare, pero el problema no. En Node, las plantillas de Bounda guardan el
registro en un fichero SQLite propio o en una base de datos PostgreSQL propia, y las dos leen lo que se acaba de escribir: no hay
un "todavía no se ve". El agujero vuelve, con cualquier runtime, en cuanto el registro se lee desde
algo eventual:

- **Una réplica de PostgreSQL.** La replicación es asíncrona por defecto: una transacción confirmada
  en el primario puede no verse todavía en la réplica.
- **DynamoDB.** Sus lecturas son eventualmente consistentes salvo que pidas `ConsistentRead`, y las
  de un índice secundario global lo son siempre.
- **Un bucket de S3 replicado en otra región.** Dentro de una región, S3 lee lo que acabas de
  escribir. La copia en otra región llega de forma asíncrona y, sin Replication Time Control, sin
  plazo garantizado.

La pregunta es la misma en todos: cuando no encuentras la entrada, ¿quién te garantiza que no
existe? Y la respuesta también: el testigo de un borrado va en almacenamiento consistente, y fuera de
lo que restauras.

## Cuando subir el listón borra una funcionalidad

Casi todo endurecimiento añade algo: una comprobación, un reintento, un test. Esta vez el resultado
fue un borrado. Se dedicaron semanas a hacer fiable el registro en KV, con marcas, cursores, un
modelo de restauraciones que simula el retraso y un barrido para los puts que llegan tarde, y la
conclusión fue que el almacén no podía hacer la promesa, se construyera lo que se construyera
encima. Quédate con lo que puedes demostrar. Quita lo que no.

Si tu log de borrados o de auditoría vive sobre almacenamiento con consistencia eventual, hazle la
misma pregunta: cuando un lector no encuentra una entrada, ¿cómo sabe que no la hay? Si la respuesta
es "ya ha pasado bastante tiempo", apunta quién te prometió cuánto.

## Míralo en marcha

La [demo](https://demo.bounda.dev/?scene=forget) funciona en Cloudflare, con un Durable Object por
visitante. Compra una entrada y abre la escena **Forget me** (olvídame): tu email desaparece de todos
los eventos de la cinta, por antiguos que sean, y el stream conserva todas sus posiciones.

Para empezar una app con el keeper ya puesto:

```bash
npm create bounda@latest my-app -- --runtime cloudflare
```

La [guía de datos personales](https://docs.bounda.dev/guides/personal-data/#the-forget-ledger)
(en inglés) explica dónde guardar el registro en cada runtime.
