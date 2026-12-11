---
title: A pull request only has to test what it can make worse
description: Bounda's CI took as long as its mutation testing. Splitting the work better across shards did not shorten it; leaving out what a change can only improve did. From 35.5 to 11.8 minutes, median.
date: 2026-12-08
kind: engineering
draft: true
---

Bounda runs mutation testing on every pull request, in every package the pull request touches.
Stryker changes the code on purpose, one small change at a time (a `<` that becomes `<=`, a condition
that becomes `true`, a block left empty), and runs the tests that cover that line again. If one
fails, the mutant is killed. If they all pass, it survives: that code could be wrong and no test
would notice. A package's mutation score is the share of its mutants that some test detects. It is
the best way I know to tell whether tests bite, and it is not free: every mutant is one more run of
the tests that cover it, and `core`, the framework's central package, has more than 45,000.

For weeks, a pull request's CI took as long as its mutation job. In the eleven days before the change
this post is about, a pull request that touched `core` took 35.5 minutes, median; everything else
(lint, types, build, tests, tests on Windows, docs) was done in 5.7. Almost thirty extra minutes to
learn whether a change passed, every time one was pushed. Since that change, the median is 11.8.

I did not get there on the first try. First I split the work better, and the pull request did not get
shorter. What shortened it was doing less: leaving out of each pull request what its change cannot
make worse, without lowering the bar it is held to.

## First try: split it better

Stryker already saves work on its own. In incremental mode it keeps a report with each mutant's
result, the tests that cover it and the ones that kill it, and on the next run it does not test again
the mutants that have not changed. Even so, the mutation job was the longest part of CI, and the
natural move was to split it better. I did, in four steps.

**Test order.** Stryker stops each mutant at the first failing test, but Vitest runs the longest files
first: the whole-app tests, which cover a lot and kill little. A sequencer of our own runs first, when
the run stops at the first failure, the files that cost least last time. On a sample of `core`'s
mutants, tests per mutant went from 4.45 to 1.61, at the same score.

**Mutation alongside everything else.** The mutation job waited for the lint, types and tests job to
finish, about ten minutes. Now it starts at the same time.

**Shards by predicted time.** A shard is a slice of a package's files, in a job of its own. Files
were split by a hash of their path, and one shard could take more than three times as long as another
in the same package. Now a plan job reads the last report, estimates how long each mutant will take
(its measured duration, or the tests it ran at its file's pace) and deals the files out from heaviest
to lightest, each to the emptiest shard. Every shard starts from the same report, and a last job
merges what they leave into the next run's report.

**As few shards as possible.** The repository shares twenty runners across all its pull requests,
and `core` always took eight. The plan now takes the fewest shards whose slowest it predicts will
finish in ten minutes.

None of that shortened the pull request. In the eleven days before splitting by time (November 14 to
25), a pull request that touched `core` took 23.6 minutes, median; in the eleven after, 35.5. `core`'s
shards went down from 8 to 6, median, but the slowest one went from 13.6 to 27.2 minutes, and 13 runs
were cut at the 60-minute timeout, where none had been cut before.

Twelve of those thirteen cuts were a single `core` shard with between 1,124 and 4,296 mutants to
test, and in most of them the merging of reports shows. Merging has its traps: test ids are only
unique within one report, so they have to be numbered again, and a shard's report leaves out the new
tests that cover none of its mutants. The merge took each test file's tests from one shard only, and
`main`'s report ended up 272 tests short. Every run took them for new ones and tested again
everything they covered: 3,049 mutants in the pull request that fixed it. Eight of the twelve cuts
had between 3,046 and 3,198 to test.

The other cut came from a file that cannot be split: `kernel/app.ts`, a single function of more than
2,000 lines, while Stryker only mutates nodes that fit whole within the line range you give it. When
the plan predicted that file above the target, it filled the other shards up to the file's
prediction, and one of them went past 60 minutes. Now every shard keeps to the target, except one
that holds a single file.

But the pull request was not only being cut: it took longer because it tested more. Each run tested
789 of `core`'s mutants, median, before the split by time, and 3,110.5 after. No split fixes that: it
splits the same work.

## What Stryker tests again

Incremental mode has one case it always tests again. A mutant that survived is tested again as soon
as a test that covers it is added or changed, in case that test kills it now. And those are the
longest runs there are: a mutant that is killed stops at the first failing test, but one that
survives runs every test that covers it, to the end, and one that timed out spends its whole limit.

An ordinary pull request edits tests, and in `core` some tests cover a lot: the ones that assemble the
whole app go through a good part of the mutants. So every pull request tested again the survivors
covered by the tests it touched. When I prepared the change, `core` had 1,345 survivors, and they
took close to half the time of a whole run.

I do not know how much each cause weighed in that jump from 789 to 3,110.5, but it held the tests the
merge lost, the survivors every edited test reopened, and a package that kept growing.

## The question a pull request asks

What a pull request needs to know is not the package's exact score. It is whether its change made it
worse.

A mutant that survived, faced with a new or edited test, can only stay alive or die. Its verdict can
only improve. If the pull request does not test it again, the score it computes is a floor: never
higher than the exact one. And if the floor passes the threshold, so does the exact score.

The same goes for a mutant that timed out, as long as every test that covers it is as it was: the
test that ran out of time is still there, and killed or timed out, the score is the same.

What can get worse is something else: new or changed code, and a killed mutant once the test that
killed it changes. That is what every pull request tests now.

## Stryker has no such option

Stryker has no option to leave out the mutants no test killed. But it reuses a killed mutant while
one of the tests that killed it is unchanged. So, before the run, every survivor goes into the report
as killed by every test that covered it. While one of them is still unchanged, Stryker reuses it
without testing it, and when the shards are merged the survivor gets its verdict back. That is the
mask:

```ts
// .github/scripts/mutation/mask.ts
const stands = ({ status, coveredBy = [] }: MutantResult): boolean =>
  coveredBy.length > 0 &&
  ((status === "Survived" && mode === "regressions") ||
    (status === "Timeout" && coveredBy.every((test) => unchanged.has(test))));
```

A trick like this can break silently the day Stryker changes inside, so it has two safeguards. A
masked mutant carries a reason that no run of Stryker writes: if Stryker stopped copying the reason
of a result it reuses, the report job would fail instead of counting those mutants as killed. And a
test runs the plan, the shards and the report on real Stryker, over a small package: it is the one
that fails if a new version changes what Stryker reuses.

The threshold moved too. No shard holds it, because a shard's report counts masked mutants as killed
and only knows its own files. The job that merges holds it, on the whole package's report, with the
same `thresholds.break` as always. The same mutants, the same thresholds, the same packages.

A survivor with new tests that have not been run against it yet is marked as such in the report.
Someone has to test it, and it is not the pull request.

## Three modes

- **`regressions`**, on every pull request and every push to `main`: what the change can have made
  worse. Its score is a floor.
- **`incremental`**, every night on `main`: that, plus the survivors the day's tests may kill. The
  score is exact again.
- **`full`**, every Sunday: every mutant again, nothing reused. It finds what an incremental mode
  cannot see, such as a result gone stale because of a change in a test helper or a dependency.

A branch that wants its exact score before the night asks for it by hand:

```bash
gh workflow run mutation.yml --ref <branch> -f mode=incremental
```

The first `full` found something right away: the configuration Stryker runs `core` with did not have
the rest of the suite's 30-second timeout, but Vitest's default of 5, and a slow test brought a shard
down before it tested a single mutant.

The short loop reached local work too. The guide for the agents that write code in the repository
asked them to run the whole package's mutation testing before every pull request, and `core`'s takes
over an hour on one machine. Now they test only the files at hand, and the whole package is CI's
job.

## What changed, in numbers

Pull requests that touched `core`, in the eleven days before `regressions` (November 26 to
December 7) and in its first days (December 7 to 11). Duration runs from when CI starts until its
last job ends, on the first attempt.

| | Before | After |
|---|---:|---:|
| Runs | 153 | 75 |
| Pull request duration, median | 35.5 min | 11.8 min |
| Pull request duration, 90th percentile | 61.3 min | 30.6 min |
| Everything that is not mutation, median | 5.7 min | 6.2 min |
| Slowest `core` shard, median | 27.2 min | 9.7 min |
| `core` shards, median | 6 | 2 |
| `core` runner minutes, median | 127.3 | 16.7 |
| `core` mutants tested, median | 3,110.5 | 257 |
| Runs with a `core` shard cut at 60 min | 13 | 1 |

A push to `main` went from 30.1 minutes, median, to 6.5. It starts from the report of the pull
request it merges, and if that report already covers its tree, it opens no shard: in 26 of the 31
that passed, it did not test a single `core` mutant.

The tail is still there, though shorter. Three runs came close to an hour, all on the first day. One
is from the pull request that split `app.ts` into 25 modules: the plan misjudged the cost of the moved
code, left 1,636 mutants in a single shard, and that shard was cut at 60 minutes, at 96%. The other
two are from a pull request that renamed and merged event types in `core` and `cli`, and there the
slow one was `cli`. Since the plan was fixed, the next day, none has gone past 43 minutes.

The old cost has not gone away: it has left the pull request. The first `full`, on December 7, tested
36,919 of `core`'s mutants in twelve shards: 396 runner minutes, and the slowest, `app.ts` alone,
52. The first three `incremental` runs tested between 956 and 1,077 of `core`'s mutants, and their
slowest shard took 29.1, 43.2 and 52.2 minutes. That is getting close to the 60-minute timeout, and
it is the next thing to look at. But nobody is waiting on it anymore.

## What I take from it

Splitting better does not change how much there is to do. Before the minutes of each shard, look at
how many mutants each run tests, and why.

And ask every check what it has to conclude. A pull request needs to know that it makes nothing
worse; the exact score can come at night. Separating the two questions weakened neither: the pull
request is held to the same threshold, with a score that is never above the real one.

## See it

The [mutation workflow](https://github.com/bounda-dev/bounda/blob/main/.github/workflows/mutation.yml)
explains the three modes in its header, and the scripts for the plan, the mask and the merge are in
`.github/scripts/mutation/`, with their tests. The
[Stryker dashboard](https://dashboard.stryker-mutator.io/reports/github.com/bounda-dev/bounda/main)
shows every package's score and every mutant.

To try the framework those tests watch over:

```bash
npm create bounda@latest my-app
```
