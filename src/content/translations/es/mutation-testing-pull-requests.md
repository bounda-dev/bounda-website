---
title: Una pull request solo tiene que probar lo que puede empeorar
description: El CI de Bounda duraba lo que su mutation testing. Repartir mejor el trabajo entre shards no lo acortó; dejar fuera de cada pull request lo que su cambio solo puede mejorar, sí. De 35,5 a 11,8 minutos de mediana.
---

Bounda pasa mutation testing en cada pull request, en cada paquete que la pull request toca. Stryker
cambia el código a propósito, un cambio pequeño cada vez (un `<` que pasa a ser `<=`, una condición
que pasa a ser `true`, un bloque que se queda vacío), y vuelve a pasar los tests que cubren esa
línea. Si alguno falla, el mutante muere. Si todos pasan, sobrevive: ese código podría estar mal y
ningún test se enteraría. La nota de un paquete, su mutation score, es el porcentaje de mutantes que
algún test detecta. Es la mejor forma que conozco de saber si los tests muerden, y no sale gratis:
cada mutante es otra pasada de los tests que lo cubren, y `core`, el paquete central del framework,
tiene más de 45.000.

Durante semanas, el CI de una pull request duró lo que su job de mutación. En los once días antes
del cambio que cuenta este post, una pull request que tocaba `core` tardaba 35,5 minutos de mediana;
todo lo demás (lint, tipos, build, tests, tests en Windows, docs) acababa en 5,7. Casi treinta
minutos de más para saber si un cambio pasaba, cada vez que se subía uno. Desde ese cambio, la
mediana es de 11,8.

No llegué ahí a la primera. Primero repartí mejor el trabajo, y la pull request no se acortó. La
acortó hacer menos: dejar fuera de cada pull request lo que su cambio no puede empeorar, sin bajar el
listón que se le exige.

## Primer intento: repartir mejor

Stryker ya ahorra trabajo por su cuenta. En modo incremental guarda en un informe el resultado de
cada mutante, con los tests que lo cubren y los que lo matan, y en la siguiente ejecución no vuelve a
probar los que no han cambiado. Aun así, el job de mutación era lo más largo del CI, y lo natural
era partirlo mejor. Eso hice, en cuatro pasos.

**El orden de los tests.** Stryker para cada mutante en el primer test que falla, pero Vitest corre
primero los ficheros más largos: los de la aplicación entera, que cubren mucho y matan poco. Un
sequencer propio corre primero, cuando la pasada se para en el primer fallo, los ficheros que menos
costaron la última vez. En una muestra de mutantes de `core`, los tests por mutante bajaron de 4,45 a
1,61, con la misma nota.

**La mutación, a la vez que lo demás.** El job de mutación esperaba a que acabara el de lint, tipos y
tests, unos diez minutos. Ahora arranca a la vez.

**Shards por tiempo previsto.** Un shard es un trozo de los ficheros de un paquete, en un job propio.
Se repartían por un hash de la ruta, y un shard podía tardar más del triple que otro del mismo
paquete. Ahora un job de plan lee el último informe, estima lo que tardará cada mutante (su duración
medida, o los tests que corrió al ritmo de su fichero) y reparte los ficheros de más pesado a más
ligero, cada uno al shard más vacío. Todos los shards parten del mismo informe, y un último job
fusiona lo que dejan en el informe de la siguiente ejecución.

**Los menos shards posibles.** El repositorio comparte veinte runners entre todas sus pull requests,
y `core` cogía siempre ocho. El plan toma ahora los menos shards cuyo más lento prevé acabar en diez
minutos.

Nada de eso acortó la pull request. En los once días anteriores al reparto por tiempo (del 14 al 25
de noviembre), una pull request que tocaba `core` tardaba 23,6 minutos de mediana; en los once
siguientes, 35,5. Los shards de `core` bajaron de 8 a 6 de mediana, pero el más lento pasó de 13,6 a
27,2 minutos, y 13 ejecuciones se cortaron en el timeout de 60, cuando antes no se había cortado
ninguna.

Doce de esos trece cortes fueron un único shard de `core` con entre 1.124 y 4.296 mutantes por
probar, y en la mayoría asoma la fusión de informes. Fusionar tiene sus trampas: los ids de los tests
solo son únicos dentro de un informe, así que hay que renumerarlos, y el informe de un shard deja
fuera los tests nuevos que no cubren ninguno de sus mutantes. La fusión tomaba los tests de cada
fichero de un solo shard, y el informe de `main` llegó a perder 272. Cada ejecución los trataba como
nuevos y volvía a probar lo que cubrían: 3.049 mutantes en la pull request que lo arregló. Ocho de
los doce cortes tenían entre 3.046 y 3.198 por probar.

El otro corte vino de un fichero que no se puede partir: `kernel/app.ts`, una sola función de más de
2.000 líneas, cuando Stryker solo muta los nodos que caben enteros en el rango de líneas que le das.
Si el plan lo preveía por encima del objetivo, llenaba los demás shards hasta la previsión de ese
fichero, y uno de ellos pasó de los 60 minutos. Ahora cada shard se queda en el objetivo, salvo el
que lleva un solo fichero.

Pero la pull request no solo se cortaba: tardaba más porque probaba más. Cada ejecución probaba 789
mutantes de `core` de mediana antes del reparto, y 3.110,5 después. Ningún reparto arregla eso:
reparte el mismo trabajo.

## Lo que Stryker repite

El modo incremental tiene un caso que repite siempre. Un mutante que sobrevivió se vuelve a probar en
cuanto aparece o cambia un test que lo cubre, por si ahora lo mata. Y esas son las pasadas más largas
que hay: un mutante que muere se para en el primer test que falla, pero uno que sobrevive pasa todos
los tests que lo cubren, hasta el final, y uno que agotó el tiempo gasta su límite entero.

Una pull request normal edita tests, y en `core` hay tests que cubren mucho: los que montan la
aplicación entera pasan por buena parte de los mutantes. Así que cada pull request volvía a probar
los supervivientes que cubrían los tests que tocaba. Cuando preparé el cambio, `core` tenía 1.345
supervivientes, y eran cerca de la mitad del tiempo de una ejecución completa.

No sé cuánto pesó cada causa en aquel salto de 789 a 3.110,5, pero ahí entraban los tests que perdía
la fusión, los supervivientes que cada test editado volvía a abrir y un paquete que no dejaba de
crecer.

## La pregunta que hace una pull request

Lo que una pull request necesita saber no es la nota exacta del paquete. Es si su cambio lo ha
empeorado.

Un mutante que sobrevivió, ante un test nuevo o editado, solo puede seguir vivo o morir. Su veredicto
solo puede mejorar. Si la pull request no lo vuelve a probar, la nota que calcula es un suelo: nunca
más alta que la exacta. Y si el suelo pasa el umbral, la nota exacta también.

Pasa lo mismo con un mutante que agotó el tiempo, mientras todos los tests que lo cubren sigan como
estaban: el test que se quedó sin tiempo sigue ahí, y muerto o por timeout, la nota es la misma.

Lo que sí puede empeorar es otra cosa: el código nuevo o cambiado, y un mutante muerto cuando cambia
el test que lo mataba. Eso es lo que prueba ahora cada pull request.

## Stryker no tiene esa opción

Stryker no deja excluir los mutantes que ningún test mató. Pero reutiliza un mutante muerto mientras
siga igual uno de los tests que lo mataron. Así que, antes de la ejecución, cada superviviente entra
en el informe como muerto por todos los tests que lo cubrían. Mientras quede uno de ellos sin
cambiar, Stryker lo reutiliza sin probarlo, y al fusionar los shards el superviviente recupera su
veredicto. Es la máscara:

```ts
// .github/scripts/mutation/mask.ts
const stands = ({ status, coveredBy = [] }: MutantResult): boolean =>
  coveredBy.length > 0 &&
  ((status === "Survived" && mode === "regressions") ||
    (status === "Timeout" && coveredBy.every((test) => unchanged.has(test))));
```

Un truco así se puede romper en silencio el día que Stryker cambie por dentro, así que tiene dos
protecciones. Un mutante enmascarado lleva una razón que ninguna ejecución de Stryker escribe: si
Stryker dejara de copiar la razón de un resultado reutilizado, el job del informe falla en vez de
contarlos como muertos. Y un test pasa el plan, los shards y el informe sobre Stryker de verdad, en
un paquete pequeño: es el que falla si una versión nueva cambia lo que reutiliza.

El umbral también cambió de sitio. Ningún shard lo aplica, porque su informe cuenta como muertos a
los enmascarados y solo conoce sus propios ficheros. Lo aplica el job que fusiona, sobre el informe
del paquete entero, con el mismo `thresholds.break` de siempre. Los mismos mutantes, los mismos
umbrales, los mismos paquetes.

Un superviviente con tests nuevos que todavía no se han probado contra él queda marcado así en el
informe. Alguien tiene que probarlo, y no es la pull request.

## Tres modos

- **`regressions`**, en cada pull request y en cada push a `main`: lo que el cambio puede haber
  empeorado. Su nota es un suelo.
- **`incremental`**, cada noche en `main`: además, los supervivientes que los tests del día pueden
  matar. La nota vuelve a ser exacta.
- **`full`**, cada domingo: todos los mutantes otra vez, sin reutilizar nada. Encuentra lo que un
  modo incremental no ve, como un resultado caducado por un cambio en un helper de tests o en una
  dependencia.

Si una rama quiere su nota exacta antes de la noche, la pide a mano:

```bash
gh workflow run mutation.yml --ref <rama> -f mode=incremental
```

El primer `full` ya encontró algo: la configuración con la que Stryker corre `core` no tenía el
timeout de 30 segundos del resto de la suite, sino los 5 de Vitest por defecto, y un test lento tumbó
un shard antes de probar ningún mutante.

El ciclo corto llegó también a local. La guía de los agentes que escriben código en el repositorio
les pedía pasar la mutación del paquete entero antes de cada pull request, y la de `core` pasa de una
hora en una máquina. Ahora prueban solo los ficheros que tienen entre manos, y el paquete entero es
cosa del CI.

## Lo que cambió, en números

Las pull requests que tocaban `core` en los once días antes de `regressions` (del 26 de noviembre al
7 de diciembre) y en sus primeros días (del 7 al 11 de diciembre). La duración va desde que
arranca el CI hasta que acaba su último job, en el primer intento.

| | Antes | Después |
|---|---:|---:|
| Ejecuciones | 153 | 75 |
| Duración de la pull request, mediana | 35,5 min | 11,8 min |
| Duración de la pull request, percentil 90 | 61,3 min | 30,6 min |
| Todo lo que no es mutación, mediana | 5,7 min | 6,2 min |
| Shard más lento de `core`, mediana | 27,2 min | 9,7 min |
| Shards de `core`, mediana | 6 | 2 |
| Minutos de runner de `core`, mediana | 127,3 | 16,7 |
| Mutantes de `core` probados, mediana | 3.110,5 | 257 |
| Ejecuciones con un shard de `core` cortado a los 60 min | 13 | 1 |

Un push a `main` bajó de 30,1 minutos de mediana a 6,5. Parte del informe de la pull request que
fusiona, y si ese informe ya cubre su árbol, no abre ningún shard: en 26 de los 31 que acabaron bien
no probó ni un mutante de `core`.

La cola sigue ahí, aunque más corta. Tres ejecuciones rondaron la hora, todas el primer día. Una es
la de la pull request que partió `app.ts` en 25 módulos: el plan costeó mal el código movido, dejó
1.636 mutantes en un solo shard y ese shard se cortó a los 60 minutos, al 96 %. Las otras dos son de
una pull request que renombraba y fusionaba tipos de evento en `core` y en `cli`, y ahí el lento fue
`cli`. Desde que se arregló el plan, al día siguiente, ninguna ha pasado de 43 minutos.

Lo de antes no ha desaparecido: se ha ido de la pull request. El primer `full`, el 7 de diciembre,
probó 36.919 mutantes de `core` en doce shards: 396 minutos de runner, y el más lento, `app.ts` solo,
52. Los tres primeros `incremental` probaron entre 956 y 1.077 mutantes de `core`, y su
shard más lento tardó 29,1, 43,2 y 52,2 minutos. Se acerca al timeout de 60, y es lo siguiente que
mirar. Pero ya no hay nadie esperando.

## Lo que me llevo

Repartir mejor no cambia cuánto hay que hacer. Antes que los minutos de cada shard, hay que mirar
cuántos mutantes prueba cada ejecución, y por qué.

Y a cada comprobación hay que preguntarle qué tiene que concluir. Una pull request necesita saber que
no empeora nada; la nota exacta puede llegar por la noche. Separar las dos preguntas no rebajó
ninguna: la pull request sigue sujeta al mismo umbral, con una nota que nunca está por encima de la
real.

## Míralo

El [workflow de mutación](https://github.com/bounda-dev/bounda/blob/main/.github/workflows/mutation.yml)
(en inglés) explica los tres modos en su cabecera, y los scripts del plan, la máscara y la fusión
están en `.github/scripts/mutation/`, con sus tests. El
[dashboard de Stryker](https://dashboard.stryker-mutator.io/reports/github.com/bounda-dev/bounda/main)
enseña la nota de cada paquete y todos sus mutantes.

Para probar el framework que vigilan esos tests:

```bash
npm create bounda@latest my-app
```
