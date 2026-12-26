---
title: Smoke batch
summary: the one command that runs every registered cookbook recipe on a fixture with the real tools, rejects anything that fails, does not decode, or is not smaller, and writes the measured rows; plus the contract a kind follows to register a case
status: draft
---

# Smoke batch

The cookbooks are prose, so nothing stops a recipe going stale while it still reads fine. The smoke
batch runs them: each registered case runs one cookbook recipe on one fixture with the real tools,
and a recipe is **verified** only by passing here. This is how a path leaves draft (see "What is
verified" in [`SKILL.md`](SKILL.md)); it is not the repository batch in [`batch.md`](batch.md).

## The one command

```sh
node skills/asset-optimization/smoke/run.mjs
```

It runs every `smoke/*.case.mjs` of this skill, in name order, and exits 0 only when every case was
verified. Paths select cases in place of discovery (a case file, or a directory of them);
`--no-record` judges without writing any table.

The tools come from the `PATH`; the batch installs nothing. A scratch install works:
`npm i svgo` somewhere, then `PATH="/that/install/node_modules/.bin:$PATH" node .../run.mjs`.

Each run makes a fresh scratch directory (`<tmp>/asset-smoke-XXXXXX`), prints it, and leaves it in
place: the files in it are what the recorded bytes were read from. Remove it when you have read them.
Inside it every case runs in a new directory of its own (`<case>-XXXXXX`), so a case never finds a
file another case wrote, even one with the same name and output.

## What every case is gated on

A case ends in one of three states, and only the first writes a row.

| State | Meaning |
|-------|---------|
| `ok` (verified) | every tool answered its version probe, the recipe exited 0 and wrote its output, the source was left byte-identical, the decoder accepted the output, and the output has **strictly fewer** bytes than the source |
| `FAIL` (failed) | the recipe ran and was rejected: a command exited non-zero, no output was written, the source was changed or removed, the decoder threw or said nothing, the output is the same size or larger, or the row does not fit the kind's table; or judging it met an error (`error:`), such as a file the recipe left unreadable |
| `SKIP` (skipped) | a tool is missing, so the recipe never ran; nothing is known about it, and it is never counted as verified |

A failed or a skipped case makes the run exit 1 and writes nothing; it never stops the batch, so
the cases after it still run and a verified one among them still writes its row. A recipe that
fails is corrected and rerun, or flagged in its cookbook entry with the failing tool and version;
it does not get a row.

## What a verified case records

The batch reads the source and output sizes itself and writes one row into the first table of
`executors/<kind>/expectations.md`, using that table's own columns. It fills `Before`, `After`, and
`Savings` (`1 - after / before`); the case fills every other column, and a case that leaves one
empty, names a column the table lacks, or supplies a byte count of its own fails. A rerun replaces
the row with the same Source and settings cells instead of adding a second. A new row goes above the
first placeholder row (`_TBD_`, or `…`).

Then mark the recipe by hand in its cookbook entry: a `**Verified**` line naming the tool versions
the run printed, and a `measured` Gains figure taken from the row.

## Registering a case

A kind registers a case by adding `smoke/<name>.case.mjs` beside the others, and its fixture under
`fixtures/`. Nothing else is edited: the batch discovers the file. The default export is:

| Field | What it is |
|-------|------------|
| `kind` | the executor; the row goes to `executors/<kind>/expectations.md`, and `recipe()` reads `executors/<kind>/cookbook.md` |
| `source` | the fixture, as a path below the skill directory |
| `output` | the file name the recipe writes in scratch |
| `tools` | every tool the case reaches for: `{ name, probe, install }`, and `pick` (a pattern) when the version is only part of the probe's first line |
| `run(context)` | runs the recipe; a throw fails the case |
| `decode(context)` | proves the output decodes with the kind's own decoder and returns one line saying what it read; a throw fails the case |
| `row(observed)` | the cells of the kind's table by column heading, except `Before`, `After`, and `Savings` |

`context` gives `source` (a scratch copy of the fixture), `output`, `scratch`, `note(text)`,
`recipe(heading)` (the cookbook entry under `### heading`: its `text`, and its fenced `blocks` by
language), and `sh(command, placeholders, { allow })`, which runs a command line in the scratch
directory with each placeholder (`IN.svg`, `OUT.png`) replaced by a quoted path, and throws on any
exit but 0 or one listed in `allow`. Take the command from `recipe()` so the cookbook is what runs;
a placeholder the command no longer holds throws. `observed` gives `before`, `after`, `savings`,
`decoded`, `versions`, and `measured` (the `**measured** smoke run (tool versions)` marker for a
Notes cell).

[`smoke/vector.case.mjs`](smoke/vector.case.mjs) is the worked example: it writes the cookbook's
`svgo.config.mjs` into scratch, runs the cookbook's command, rejects an output that lost or changed
the fixture's `viewBox` (the renders cannot show that), renders both SVGs with resvg, and compares
the renders. The gate tests in `smoke/kit.test.ts` drive the same judgement with stand-in
commands, and run the vector case over stand-in tools so a renamed cookbook heading fails in CI.
