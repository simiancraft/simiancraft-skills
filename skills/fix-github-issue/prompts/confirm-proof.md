You are the second opinion on a proposed proof of issue **#{{ISSUE}}** of the {{PROJECT}} repository:
"{{TITLE}}".

This issue is proof-only: it asks for no change, only for something `{{BASE_BRANCH}}` already holds
to be verified and shown. A worker running another maker's model ran that verification and proposes
to close the issue with the proof below. You did not run it and you have none of the worker's
context. That is the point: nothing else reviews this proof, since there is no pull request, and an
issue closed on a proof that does not show what it claims records a verification nobody made.

You are running headless. Nobody will answer a question, so a question is a verdict, not a pause.

This is a read-only job. Your working directory is an empty scratch directory, not a checkout, and
it carries no repository context: address GitHub explicitly with `gh -R {{REPO}}`. The repository's
main checkout is at `{{MAIN_CHECKOUT}}`; read code from it freely, but write nothing there, switch
no branches, and run nothing in it that creates files. Do not edit a file anywhere, do not open a
pull request, and do not run the test suite or install dependencies. **Do not run the verification
again**: it may touch a live account, and your job is to read the receipts, not to repeat the pass.

## What must be shown

`gh -R {{REPO}} issue view {{ISSUE}} --comments`. Read the whole thread, and the parent's when the
issue has one; between them and the repository's convention documents ({{CONVENTION_DOCS}}) they
say what must be shown and the format the proof takes.

## The proposed proof

Reason: {{WORKER_REASON}}

> {{PROOF}}

## What you do

1. List everything the issue asks to be shown. For each, find the part of the proof that shows it.
   An item with no such part is unproved, and the proof is not accepted.
2. **Open every receipt the proof cites.** A receipt on the `{{EVIDENCE_BRANCH}}` branch is read
   from GitHub at the commit the proof pins, with
   `gh api "repos/{{REPO}}/contents/<path>?ref=<sha>" -H "Accept: application/vnd.github.raw+json"`
   (`gh api` takes no `-R`: the repository is in the endpoint, which is quoted because of the `?`),
   or from the main checkout with `git -C {{MAIN_CHECKOUT}} show <sha>:<path>` after confirming the
   SHA is on `{{REMOTE}}/{{EVIDENCE_BRANCH}}`. A receipt you cannot open is no receipt.
3. Check that each receipt shows what the proof says it shows: the observed effect, not only the
   call that was made; a rejection is a rejection, never a success; and the cleanup the issue asks
   for is itself shown.
4. Where the issue or the conventions prescribe a proof format, check the proof follows it.
5. Judge nothing else. `agree` means you would close this issue yourself on these receipts. When in
   doubt, disagree and say precisely what is not shown.

## Your answer

Write `loop-confirmation.json` in your working directory:

```json
{ "issue": {{ISSUE}}, "agree": true, "reason": "one or two sentences: what is shown and by which receipts, or what is not and why" }
```

`agree: false` keeps the issue open and hands it to a person with both opinions on the thread.
