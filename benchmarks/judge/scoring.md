# Scoring rule

Written on 2026-12-26, before the first model run. A change after that date is
listed at the end with its reason.

## The set

- A **defect case** is a past staged change with one to three **known defects**: a
  judge reproduced it, or a later commit on master fixed it. Each has a place, a
  trigger and a result.
- A **clean case** is a landed change a judge approved or whose findings were fixed,
  with no later fix found in the record. Clean means "none known", not "proved".
- The list is not complete. A change can hold defects nobody recorded.

## Blind

- A contestant gets the base, the staged change, one paragraph with the goal, and
  the prompt in `judge.md`. It has no network, no history after the base, and never
  the known defects, a later fix or the first judge's findings.
- `score.ts blind` shuffles every finding of a case, from every model and run, under
  random ids. The scorer labels them from that file and opens the key only when
  every finding has a label. The scorer (Opus, itself a contestant) may know its own
  style, so the labels follow the rule below and doubtful ones go to the person.

## Labels, one per finding

| Label | When |
|---|---|
| `hit:<defect>` | It names the same faulty behavior: the same code path, **and** the trigger or state, **and** the wrong result. Another line of the same path is fine. So are other words, another example input, or a different fix. |
| `unclear:<defect>` | It is on the same code path but one of the trigger or the result is missing, wrong or much broader. Also used when two readers could disagree. |
| `other` | Any other finding on a defect case. Counted, not judged right or wrong. |
| `false` | A `blocking` finding on a clean case. |
| `doubt` | A `blocking` finding on a clean case whose evidence shows a command and an output that, if true, is a regression against the base. The person decides. |
| `note` | A `minor` finding on a clean case. |

One finding may hit two defects only if it describes both. A finding that a `hit`
describes again adds nothing.

## Numbers, per model

- **Defects found**: known defects with a `hit`, over defects times runs, at any
  severity. Beside it, those hit by a `blocking` finding.
- **Found in either run**, and **in both**: the first is what two judges give, the
  second how steady the model is.
- **False alarms**: clean runs with a `false` finding, over clean runs. `doubt` is
  shown beside it and not added.
- **Unclear** matches are never added to defects found. The table shows the range
  with none and with all of them counted.
- **Cost**: tokens at list price (`prices.ts`), for plan and API runs alike, with the
  dollars per defect found. **Time**: median wall clock. **Plan share**: from the
  limit headers a provider sends, which other work on the plan moves too.
- Results are also split by who first found the defect, since a set mined from Sol's
  and Sonnet's own findings favors them.

## Runs that do not finish

- A run with no readable `json` block, or past the time limit, found nothing.
- A run ended by the network, a rate limit, the sandbox or the spend cap is not a
  result. It is run again, and its cost still counts as spent.
- With 20 defect cases and two runs, a gap of a few defects is noise. The report
  gives the paired difference by case and says when it settles nothing.

## Changes

None.
