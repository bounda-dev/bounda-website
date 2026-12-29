---
title: Turn a production failure into a test, without copying the database
description: The error says what failed, not why. What it takes to repeat it on your machine, how to replace personal data without losing the failure, and how Bounda 0.9.0 does it with one command.
date: 2026-12-29
kind: engineering
---

A customer cancels a €60 order and the refund fails:

```
Error: Refund not allowed for this order
```

The order cost 60, the customer paid 60, and the code tries to refund 60. You try it on your machine
with an order just like it, and it works.

The error says what failed, not why. The reason lies in what happened to that order earlier, in the
production database, next to the email and the address of every one of your customers.

## The three usual workarounds

- **Copy the database.** From that moment on, the data of all your customers is on your laptop too. If
  one of them asks you to erase it, your copy never hears about it.
- **Anonymise a copy.** Better, but someone has to maintain the list of columns to replace. The one that
  was added last month and nobody wrote down slips through as it is.
- **Add logs and wait.** It has to happen again, to another customer.

And a copy shows how the order is **now**, not how it was when it failed. If anyone has touched it
since, what you are looking for may be gone.

## What you really need

To repeat a failure you don't need the database. You need what the failing code read, as it was at that
moment. Here that is a single order, with what happened to it:

| | |
|---|---|
| December 3 | order for €60, from `ana@example.com` |
| December 9 | refund of €20: "Ana got a broken cup" |
| December 28 | order cancelled |

Now it's clear. She'd already had €20 back for a broken cup, which left 40, and the cancellation code
always refunds the total. The clue is the second line, and the error doesn't mention it.

Only one thing stands between that and a test: Ana.

## Replace the data without losing the failure

The first idea is to put `"xxx"` in every personal field, and many failures are lost that way. The new
value has to do two things:

- **Keep the shape**: the same length and the same punctuation. An email without `@` fails somewhere else, and
  a text that didn't fit on a label now fits.
- **Always be the same for the same value.** Otherwise, two orders from one customer look like they come
  from two.

And you have to find the copies: Ana's name is also in the reason for the refund.

All of this can be done by hand, and for a one-off failure it is worth it. Bounda does it with one
command.

## With one command

[Bounda](https://bounda.dev) is the TypeScript framework I am building, and this is the headline feature
of version 0.9.0, out today. It uses event sourcing: instead of storing how an order is, it stores each
thing that happens to it, as in the table above. That is why it can go back to the moment of the
failure. And since you say whether each piece of data is personal when you define it, it also knows
which fields to replace.

In Bounda, the refund is a file that runs in the background when an order is cancelled. If it fails, it
is retried. If the attempts run out, the failure is stored with an id, which
`bounda dead-letters list` gives you. With that id, from anywhere your app can reach that database:

```bash
bounda reproduce 6ddb1fc9-63d2-5c3c-9f3c-073302e6a268 --output tests/refund.test.ts
```

What you take to your machine is two files: a test, and what the failing code read. You run it and
get the same error:

```
FAIL  tests/refund.test.ts > order.refundOnOrderCancelled handles OrderCancelled
Error: Refund not allowed for this order
 ❯ app/domain/order/policies/refund-on-order-cancelled.ts:9:30
```

This is what changes in the file:

| | In production | In your test |
|---|---|---|
| Order | `ana-ruiz-7`, `ana@example.com`, 60 | `vdv-toxg-5`, `rnd@vncionu.frz`, 60 |
| Refund | `ana-ruiz-7`, 20, `Ana got a broken cup` | `vdv-toxg-5`, 20, `Xou crw k ugytuv upf` |
| Cancellation | 60 | 60 |

Ana's name and email are gone, and the €20 are still there. You change the code to refund what is left,
the test passes, and it stays in your repository so that it can't come back unnoticed.

## What it doesn't do

- **It doesn't promise that nothing personal is left in the file.** It replaces what you marked and the
  copies it recognises. A surname on its own, in a field you marked as not personal, stays. Read the file
  before you commit it. The [guide](https://docs.bounda.dev/guides/reproducing-a-failure/#what-is-in-the-file)
  says what is replaced and what is not.
- **It doesn't know what an external service answered**, such as the payment provider, because Bounda
  doesn't store it. If the failure depended on that, it tells you, and leaves a place in the test to
  write the answer.
- **Not every failure repeats.** If it depended on the exact value of something that was replaced, or on
  something that is in no event, it warns you that it doesn't fail the same way.
- **It only keeps what fails in the background.** An error while serving a request is not stored.
- **It has to be there beforehand.** You can add Bounda to an app you already have, but it only repeats
  the failures of what is written with it.

## Try it

Create a project with Node and SQLite. There is nothing else to install:

```bash
npm create bounda@latest my-shop
cd my-shop
```

Add a file with a failure that depends on personal data: a note for the courier that
doesn't fit on the label.

```ts
// app/domain/order/policies/print-label-on-order-placed.ts
import type { Policy } from "./+types/print-label-on-order-placed";

export const handler = async ({ event }: Policy.HandlerArgs) => {
  const note = event.payload.deliveryNote ?? "";
  if (note.length > 20) throw new Error("Label not printed");
};
```

In `src/main.ts`, give the order a long note:

```ts
await app.commands.placeOrder({
  orderId: randomUUID(),
  customerId: "ada",
  total: 42,
  deliveryNote: "Leave it with Ana at number 3",
});
```

And in `bounda.config.ts`, inside `runtime`, turn off the retries so you don't have to wait:

```ts
policies: { retry: { strategy: "fixed", maxAttempts: 1 } },
```

Now make it fail, find its id and turn it into a test:

```bash
npx bounda generate
npm start
npx bounda dead-letters list
npx bounda reproduce <id> --output tests/label.test.ts
npm test
```

The last command has to fail with `Label not printed`. Open `tests/label.json`: the note is now something
like `Rndvn ci onuf Rzc np tnghjs 2`. It says nothing about Ana, and it still doesn't fit.

## Also in 0.9.0

Bounda runs on Bun 1.5 without Node installed, and there are fixes to how a person's data is erased. If
you already use it, read the
[release notes](https://github.com/bounda-dev/bounda/releases/tag/%40bounda-dev%2Fcore%400.9.0) before you
upgrade.

And even if you don't use Bounda, try this with the last failure you had in production: write down what
data the failing code read. It is probably much less than you were about to copy.
