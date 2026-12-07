# Unslop: The Catalog

> Reference for the `unslop` skill. Smells by family, the rung that usually proves the cut, and
> what makes one load-bearing or a bug instead.

Read each file end to end before listing candidates; slop hides mid-file.

| Family | Smells | Rung | Not a cut when |
|---|---|---|---|
| **Dead** | unused imports, locals, parameters, exports, files, and dependencies; unreachable branches; commented-out code; a flag that never flips; an option every caller sets the same way; an old path left beside the new one | `search` | a dynamic or boundary edge reaches it; an interface or framework fixes the signature; the flag is flipped remotely; the old path still has callers and behaves differently from the new one (`needs-decision`) |
| **Defensive** | null checks and defaults on what the types guarantee; a `try`/`catch` that rethrows; a fallback a closed set cannot reach; the same validation at every layer; needless casts | `types` | the types lie (the value came from the network, storage, a parse, or a cast): the missing validation at that edge is the bug. The guard is about what a type cannot say (`NaN`, empty, negative), or the value enters through a published export (`needs-decision`). A `catch` that swallows is behavior: a bug, or `needs-decision` |
| **Speculative** | an interface, factory, or strategy with one implementation; a wrapper that only forwards; a generic with one instantiation; an extension point with one entry; a shim for what was never released | `search`, then `types` | a test or a plugin supplies the second implementation; something outside the repository can plug into it, or it was released, or may have been (`needs-decision`). A comment promising more "later" is the smell, not a reason |
| **State** | a value derivable from other state; booleans encoding one status; a synced copy of a prop or server value; state above its only reader; a cache nothing measured | `tests` or `observation` | the copy is a draft the user edits; a measurement justifies it |
| **Tangle** | nested conditionals; a boolean parameter that selects behavior; one condition tested in several places; the same branch over a closed set at several sites | `tests` | the flag is data at the call site, not a literal |
| **Duplication** | near-clones; a local rewrite of what the repository or a dependency provides; one type or constant declared twice | `tests` | they change for different reasons; the existing one differs in an edge case (say which) |
| **Narration** | comments that restate the code, describe the change ("now uses", "added for"), or address a reviewer; doc comments restating the signature; banners; a `TODO` with no owner | `search` | it says why; published docs are generated from it; the `TODO` names real debt (open the issue and cite it). When the code contradicts the comment and the code is wrong, that is a bug |
| **Suppression** | a lint or type ignore without a real reason; `any` and blanket casts; a skipped test; a per-file exclusion | `types` | its written reason still holds. Unskip a test: green, keep it; red, a bug (if it stays open, the skip stays and cites it); never delete it to get green |
| **Hollow tests** | no assertion, or asserting a constant or its own mock; duplicates; unused fixtures and mocks | `tests`: it still passes with what it claims to cover broken | their names pin different incidents. A merely weak test is reported, not replaced |
| **Residue** | debug output (the one cut that changes what is printed: list it under calls made without asking); scratch, backup, and summary files; generator leftovers | `search` | it is the project's logging, or its convention. A stub or hardcoded result presented as done is a bug; a credential is a private report |
| **Docs** | prose describing what the code lacks; one fact in two places; marketing register in technical prose | `search` | it is the author's voice: cut what is false or duplicated, and leave rewriting to them. A doc that promises unfinished code belongs to that bug. Text an agent executes (a skill, a prompt, `AGENTS.md`) is code: cut only what a search proves dead or false; the rest needs an eval before and after |
| **Config** | a key set to its default; an override for a path that is gone; a script nothing runs; a variable read but never set | `search` | a deployment sets it; people run it by hand (`needs-decision`) |
| **Layers** | one layer doing its neighbor's job: a view fetching, a handler persisting, a leaf deciding what its parent decided | `tests` or `observation` | on a React surface this is `zone-composer`'s catalog, not this row; where the repository has not adopted that pattern, applying it is a redesign. Replacing one component with another at the same position remounts it: focus, scroll, and mount animations reset where static markup shows no change (`observation`, or `unproven`) |

Looks like slop and is not: a comment that says why; validation where untrusted input enters; an
accessibility label or test ID; an explicit case for every member of a closed set; platform twins;
compatibility code for a released version; a log line an alarm matches; a test named for an
incident.

A new smell goes in the family whose rung and exception it shares.
