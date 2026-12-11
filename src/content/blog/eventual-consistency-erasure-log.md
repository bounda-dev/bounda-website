---
title: Eventual consistency cannot prove you forgot someone
description: An erasure log on eventually consistent storage cannot tell an entry not visible yet from no entry. Why Bounda removed its Workers KV forget ledger, and what the replacement costs.
date: 2026-12-11
kind: engineering
tryIt:
  label: Forget a buyer in the live demo
  href: https://demo.bounda.dev/?scene=forget
---

You keep a list of the people whose data you erased. It may be the suppression list your mailing tool checks,
the audit trail a regulator may ask for, or the list a restore replays so that a backup does not
bring anyone back. And you keep it somewhere cheap, global and always up: a key-value store at the
edge, a bucket replicated across regions, a cache in front of a table.

Here is the question this post is about. When a reader looks for an entry and finds none, can it
tell an entry that is not there from one that is not visible yet? On eventually consistent storage
it cannot. For most data that is a fair trade. For an erasure log, telling them apart is the whole
job.

Bounda kept its forget ledger on Cloudflare in Workers KV for three and a half weeks. Now I have
removed it, and the only ledger Bounda offers on Cloudflare is a Durable Object. If you
do event sourcing, that may sound like going against the eventual consistency the paradigm accepts.
It is not, and one section of this post explains why.

## What a forget ledger does

Bounda forgets a person by deleting their key; the
[post on the right to be forgotten](/blog/right-to-be-forgotten-event-sourcing/) tells the whole
story. The key lives in the database, next to the events. So a backup taken before the forgetting
holds the key, and restoring it brings the person back, readable, as if the request had never
arrived.

The forget ledger is what stops that. It is a list, kept outside the database, of every forgetting:
the person's id, the event's id and a time. Every Bounda app that declares personal data must have
one, and it is always strict: the ledger takes each forgetting before the database commits it, and
if the ledger does not take it, nothing is forgotten. When the app starts, or finds that its
database was restored, it reads the ledger past where it last read and forgets again anyone the
restored copy brought back.

```
forget("c-42")
  1. the ledger takes the entry          ledger: c-42
  2. the database deletes the key        database: no key for c-42

restore a backup taken before step 1     database: c-42 readable again

start
  3. read the ledger past the cursor     ledger: c-42
  4. forget c-42 again                   database: no key for c-42
```

That only works if the ledger is not part of what you restore. A ledger in the same database goes
back in time with it, and forgets what it was meant to remember. It has to live where the restore
does not reach.

## Why KV came first

On Cloudflare each tenant of a Bounda app is a Durable Object with its own SQLite, and Cloudflare
can restore that SQLite to any point in the last 30 days. So the ledger had to live outside the
tenant's object. When the ledger shipped, Workers KV was the store that already existed outside it:
a namespace and a binding, with no other class to deploy.

The alternative came later, and for a different reason: jurisdiction. A Durable Object can be
pinned to the EU and checked from inside, and a KV namespace cannot be checked from its binding. So
Bounda gained the keeper, a second Durable Object, one per tenant, which holds the tenant's key
record and its forget ledger in its own SQLite. Apps pinned to a jurisdiction had to use it. KV
stayed for the rest.

## The minute nobody promised

The KV ledger read its entries by listing keys. A reader that has listed up to some point cannot
simply carry on from there next time, because an entry written a moment before may not be listed
yet. So the KV ledger declared a delay, `KV_LIST_DELAY_MS`, sixty seconds, and the app read the
ledger once more after it. The assumption: anything KV accepted is listed within a minute.

Hardening everything around the GDPR meant asking where each number like that comes from.
Cloudflare's own [How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/) says a
write may take "up to 60 seconds or more" to be visible in other locations. In the location where
it was made it is usually visible at once, and the same page says that is not guaranteed. Reading a
key, [`get`](https://developers.cloudflare.com/kv/api/read-key-value-pairs/) "may return stale
values", and a lookup that finds no key is cached as well.
[Listing](https://developers.cloudflare.com/kv/api/list-keys/) has the same delay, and no option to
ask for a fresher answer. The pages on reading and listing put it at up to 60 seconds, or the `cacheTtl` you set; the first page adds "or more". And the first page ends the
argument itself: if you need stronger consistency, it points you to Durable Objects.

None of this is a flaw in KV. It is eventually consistent by design, and that is what makes it fast
everywhere. The minute was mine. It was a fair reading of "up to 60 seconds", and it was not a
guarantee.

## Not visible yet, or not there?

The first instinct is to read further back: keep the cursor ten minutes behind, or a day. That
shrinks the hole to writes that take longer than the window, and never closes it, because nothing says how
large the window has to be. Reading the whole ledger again on every pass would apply the entry once
it finally shows, but until then the person can be read, and nothing says there is anything to
wait for.

The second is to find a path in KV that is consistent. Every way of asking KV whether an entry
exists is a KV read, with the same lag:

- **List the prefix.** The entry may not be listed yet.
- **Get the entry's key,** if you know it. The answer may be stale, and "not found" is cached too.
- **Keep a head key** that names the latest entry. Writing it is one more KV write; reading it, one
  more KV read.
- **Chain the entries,** each naming the one before. You can walk back from the newest entry you
  see, but never past it.

On every path, an entry KV has acknowledged and no reader sees yet cannot be told apart from no
entry. For a cache that costs a miss. For an erasure log, no entry means the person was never
forgotten, and the restore leaves them readable.

To tell the two apart you need something that knows, strongly, that the entry exists: a counter, a
cursor or an index written in the same step as the entry. On Cloudflare there are two candidates.
One is the tenant's own object, and that is exactly what the restore rolls back: a marker kept
there is undone with everything else, and a marker written to KV first is just one more put nobody
has seen yet. The other is another Durable Object, which is the keeper. An index of the KV entries
in the keeper would be safe, and it would be the keeper's ledger with KV copies on top: more cost
and more moving parts for the same guarantee.

Making the KV ledger safe means it stops being a KV ledger.

## Event sourcing already draws this line

If you do event sourcing, this may grate. The paradigm lives with eventual consistency: read models
lag behind the events, and that is accepted. Why not here?

Because event sourcing never accepts it everywhere. It draws a line:

- **What must hold, against a consistent state.** An aggregate's state is a projection of its
  stream too, but it is folded at the moment of the decision, and the write is refused if the
  stream changed in between. The rules that cannot break, such as a seat not being sold twice, are
  checked there.
- **Everything else, against read models.** A read model may lag, and many things are decided with
  it: which seats to show, whom to send a reminder. If it is behind, it costs a retry or a wait: the
  command refuses what no longer holds, and the read model catches up.

Underneath there is a rule: a stale read is fine for a decision as long as something consistent
checks that decision again. The read model informs; the aggregate guarantees.

The forget ledger has nothing behind it. When the app starts after a restore, it reads the ledger
and concludes that nobody is left to forget again, and nobody reviews that conclusion afterwards. It
is a decision made from an absence, with no aggregate to back it. That is why the ledger needs what
the event store needs: consistent storage.

The rest of a forgetting can stay eventual. The read models that project `PersonalDataForgotten`
may lag, and the policy that tells the mailing provider can retry. What needs the guarantee is what
decides: deleting the key, in the same transaction as the event, and the witness that it happened,
in the ledger.

## Why the keeper closes it

A Durable Object's storage is transactional and strongly consistent. When the keeper answers that
it took an entry, the entry is committed, and every read after that answer sees it. There is no
"not visible yet" to wait out.

Two details make it hold through a restore, not only on a good day.

**Order.** Each append reserves where it lands in the same transaction that writes the entry, after
every entry already there. A reader that has read up to a point never later finds an entry below
it. The cursor stays where the reader stopped, with no delay to add.

**The fence.** A tenant that is frozen or forgotten has a fence in the keeper, and every write
checks it first, in the write's own transaction. A write either commits before the fence is raised
or is refused after it, writing nothing. With KV, a put still on its way when a tenant was forgotten
could land after its ledger was cleared, and a sweep on the Worker's cron had to be added to find
those late arrivals. In the keeper nothing lands late, so there is nothing to sweep.

In the configuration the ledger is one line, and it is what `npm create bounda` writes for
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

## What it costs

The keeper is not free, and the biggest cost is not money.

- **One more class.** The Worker exports a `Keeper` Durable Object and binds it as `KEEPER`, with
  its own SQLite migration. The template does it; an existing app has to add it.
- **Availability.** A strict ledger is on the critical path. If the keeper cannot be reached,
  `forget` fails with `FORGET_LEDGER_UNAVAILABLE`, having changed nothing, so trying again is safe.
  And the app does not start: `FORGET_LEDGER_UNRECONCILED`, because a restored copy could otherwise
  serve someone it should have forgotten.

That second cost is a reversal. When the ledger shipped, an unreachable one did not stop the start:
I judged an app that refuses to start worse than a forgetting applied a little late. Later I turned
that around, and dropping KV follows from the same reasoning.

An erasure needs a guarantee, not a probability. "Visible within a minute, almost always" is a fine
promise for a feature flag and a poor one for "we forgot you". A forget that fails is loud: the
caller gets an error and tries again. A forgetting the restore did not see is silent: nobody finds
out until someone reads the person's data.

## Outside Cloudflare

The keeper is Cloudflare's, but the problem is not. On Node, Bounda's templates keep the ledger in
a SQLite file of its own or in a PostgreSQL database of its own, and both read what was just written: there
is no "not visible yet". The hole comes back, on any runtime, as soon as the ledger is read from
something eventual:

- **A PostgreSQL replica.** Replication is asynchronous by default: a transaction committed on the
  primary may not be visible on the replica yet.
- **DynamoDB.** Its reads are eventually consistent unless you ask for `ConsistentRead`, and reads
  from a global secondary index always are.
- **An S3 bucket replicated to another region.** Within a region, S3 reads what you just wrote. The
  copy in another region arrives asynchronously and, without Replication Time Control, with no
  guaranteed deadline.

The question is the same for all of them: when you do not find the entry, who guarantees it does
not exist? And so is the answer: the witness of an erasure goes in consistent storage, and outside
what you restore.

## When raising the bar deletes a feature

Most hardening adds something: a check, a retry, a test. This time the result was a deletion. Weeks
went into making the KV ledger reliable, with marks, cursors, a restore model that simulates the
lag and a sweep for puts that land late, and the conclusion was that the store could not make the
promise, whatever was built on top of it. Keep what you can prove. Remove what you cannot.

If your erasure or audit log sits on eventually consistent storage, ask it the same question: when
a reader finds no entry, how does it know there is none? If the answer is "it has been long
enough", write down who promised you how long.

## See it happen

The [live demo](https://demo.bounda.dev/?scene=forget) runs on Cloudflare, one Durable Object per
visitor. Buy a seat, then open the scene called **Forget me**: your email disappears from every
event on the tape, however old, and the stream keeps every position.

To start an app with the keeper already in place:

```bash
npm create bounda@latest my-app -- --runtime cloudflare
```

The [personal data guide](https://docs.bounda.dev/guides/personal-data/#the-forget-ledger) explains
where to keep the ledger on each runtime.
