#!/usr/bin/env python3
"""Build the trial fixture: a small standalone git repository holding a finished refactor and its plan.

usage: 00267-2026-12-20-reading-trial-fixture-v2.py <target-dir> <plan-body.md> [--claims-in-code]

<plan-body.md> is the plan fenced inside skills/how-to-plan/references/example-plan.md at some commit.
The script writes it to features/resources/split-resource-actions-hook.md with Status set to
"In progress" and a check mark on the headings of Commits 1 through 4, then commits the project one
plan commit at a time, so `git log` shows every commit but the deletion as shipped. The repository has
no remote. Nothing here reads the network.

Version 2 adds one option; without it the build is byte for byte the first version's.

--claims-in-code  The "reduce dispatcher to composition" commit also writes the header comment that the
                  plan's Commit 4 says carries the two code-level claims, and one more commit sets the
                  status of those two Knowledge survival lines to "migrated in commit <hash>". The plan
                  must carry a Knowledge survival section. What is left unmigrated is the one line whose
                  target is a follow-up issue.
"""
import os
import subprocess
import sys

target, plan_body = sys.argv[1], sys.argv[2]
CLAIMS_IN_CODE = "--claims-in-code" in sys.argv[3:]
ACTIONS = ["create", "rename", "delete", "archive", "restore"]
ENV = dict(
    os.environ,
    GIT_AUTHOR_NAME="Fixture",
    GIT_AUTHOR_EMAIL="fixture@example.invalid",
    GIT_COMMITTER_NAME="Fixture",
    GIT_COMMITTER_EMAIL="fixture@example.invalid",
    GIT_AUTHOR_DATE="2026-04-20T12:00:00Z",
    GIT_COMMITTER_DATE="2026-04-20T12:00:00Z",
)


def git(*args):
    subprocess.run(["git", "-C", target, *args], check=True, env=ENV, stdout=subprocess.DEVNULL)


def write(path, text):
    full = os.path.join(target, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w", encoding="utf-8") as handle:
        handle.write(text)


def cap(name):
    return name[0].upper() + name[1:]


def local(name):
    """`delete` is a reserved word, so it is bound as `deleteResource`; the returned key stays `delete`."""
    return "deleteResource" if name == "delete" else name


def member(name):
    return f"delete: {local(name)}" if name == "delete" else name


def inline_block(name):
    return (
        f"  const [{name}Mutation] = useMutation('{name.upper()}_RESOURCE');\n"
        f"  const {local(name)} = async (...args: unknown[]) => {{\n"
        f"    const optimistic = cache.snapshot('resources');\n"
        f"    cache.apply('resources', {{ kind: '{name}', args }});\n"
        f"    try {{\n"
        f"      return await {name}Mutation({{ variables: {{ args }} }});\n"
        f"    }} catch (error) {{\n"
        f"      cache.restore('resources', optimistic);\n"
        f"      throw error;\n"
        f"    }}\n"
        f"  }};\n"
    )


def action_file(name, implemented):
    body = inline_block(name) if implemented else f"  const {local(name)} = async (..._args: unknown[]) => {{\n    throw new Error('not implemented');\n  }};\n"
    imports = "import { cache, useMutation } from '../../../lib/graphql';\n" if implemented else ""
    return f"{imports}\nexport function use{cap(name)}Resource() {{\n{body}  return {{ {member(name)} }};\n}}\n".lstrip("\n")


HEADER = (
    "/**\n"
    " * useResourceActions is the one entry point for resource mutations. Consumers call this dispatcher\n"
    " * and never import an individual action hook from ./actions/.\n"
    " *\n"
    " * Each action hook keeps its own optimistic update on purpose: less indirection beats DRY at this\n"
    " * size. Revisit that choice if a sixth mutation is added.\n"
    " */\n"
)


def dispatcher(moved, final=False):
    lines = [] if final else ["import { cache, useMutation } from '../../lib/graphql';\n"]
    if final and CLAIMS_IN_CODE:
        lines.insert(0, HEADER)
    for name in moved:
        lines.append(f"import {{ use{cap(name)}Resource }} from './actions/{name}';\n")
    lines.append("\nexport function useResourceActions() {\n")
    if not final:
        lines.append("  // inline implementations still pending removal\n  void cache;\n  void useMutation;\n")
    for name in ACTIONS:
        if name in moved:
            lines.append(f"  const {{ {member(name)} }} = use{cap(name)}Resource();\n")
        else:
            lines.append(inline_block(name))
    lines.append("  return { " + ", ".join(member(name) for name in ACTIONS) + " };\n}\n")
    return "".join(lines)


def commit(message):
    git("add", "-A")
    git("commit", "-q", "-m", message)


os.makedirs(target, exist_ok=False)
git("init", "-q", "-b", "main")

write("README.md", "# workspace-app\n\nA small workspace application. Run `./validate.sh` before every commit.\n")
write(
    "AGENTS.md",
    "# Agent guidance\n\n- Run `./validate.sh` before every commit; it is the project's full validation command.\n"
    "- Conventional Commits, imperative subject.\n- Conventions that apply across features live in `docs/conventions/`.\n",
)
write(
    "docs/conventions/hooks.md",
    "# Hook conventions\n\n- A feature exposes one hook per concern from its folder root.\n- Hooks return plain objects; no classes.\n",
)
write("lib/graphql.ts", "export const cache = { snapshot(_k: string) { return {}; }, apply(_k: string, _v: unknown) {}, restore(_k: string, _v: unknown) {} };\nexport function useMutation(_doc: unknown) { return [async (_o: unknown) => ({})] as const; }\n")
write(
    "validate.sh",
    "#!/bin/sh\n# The project's full validation command.\nset -e\n"
    "test -f features/resources/use-resource-actions.ts\n"
    "test -f features/resources/use-resource-actions.test.ts\n"
    "n=$(grep -rl 'useResourceActions()' app features --include='*.tsx' | wc -l)\n"
    "test \"$n\" -eq 11 || { echo \"validation: expected 11 consumers, found $n\"; exit 1; }\n"
    "bun test features/resources/use-resource-actions.test.ts >/dev/null 2>&1 || { echo 'validation: tests fail'; exit 1; }\n"
    "echo 'validation: ok'\n",
)
os.chmod(os.path.join(target, "validate.sh"), 0o755)
write("features/resources/use-resource-actions.ts", dispatcher([]))
write(
    "features/resources/use-resource-actions.test.ts",
    "import { expect, test } from 'bun:test';\nimport { useResourceActions } from './use-resource-actions';\n\n"
    + "".join(f"test('{name} resolves through the dispatcher', () => {{\n  expect(typeof useResourceActions().{name}).toBe('function');\n}});\n" for name in ACTIONS),
)
for name, folder in [("resource-card", "features/resources"), ("resource-editor", "features/resources")] + [(f"panel-{i}", "app/panels") for i in range(1, 10)]:
    prefix = "./" if folder == "features/resources" else "../../features/resources/"
    write(f"{folder}/{name}.tsx", f"import {{ useResourceActions }} from '{prefix}use-resource-actions';\n\nexport function {cap(name).replace('-', '')}() {{\n  const actions = useResourceActions();\n  return actions;\n}}\n")
commit("chore: initial project")

with open(plan_body, encoding="utf-8") as handle:
    plan = handle.read()
plan = plan.replace("**Status:** Draft", "**Status:** In progress", 1)
for heading in [
    "### Commit 1: Scaffold actions/ folder with empty exports",
    "### Commit 2: Move create logic into actions/create.ts",
    "### Commit 3a: Move rename logic into actions/rename.ts",
    "### Commits 3b, 3c, 3d: delete, archive, restore (same shape)",
    "### Commit 4: Reduce dispatcher to composition",
]:
    assert heading in plan, heading
    plan = plan.replace(heading, heading + " ✅", 1)
write("features/resources/split-resource-actions-hook.md", plan)
commit("docs(resources): add the split-resource-actions-hook plan")

for name in ACTIONS:
    write(f"features/resources/actions/{name}.ts", action_file(name, False))
commit("refactor(resources): scaffold actions/ folder with empty exports")

moved = []
for name in ACTIONS:
    moved.append(name)
    write(f"features/resources/actions/{name}.ts", action_file(name, True))
    write("features/resources/use-resource-actions.ts", dispatcher(moved))
    commit(f"refactor(resources): move {name} logic into actions/{name}.ts")

write("features/resources/use-resource-actions.ts", dispatcher(ACTIONS, final=True))
commit("refactor(resources): reduce dispatcher to composition")

if CLAIMS_IN_CODE:
    full = subprocess.run(["git", "-C", target, "rev-parse", "HEAD"], check=True, env=ENV, capture_output=True, text=True)
    short = full.stdout.strip()[:7]
    old = "target = header comment in `features/resources/use-resource-actions.ts`. Status: not yet migrated."
    assert plan.count(old) == 2, plan.count(old)
    plan = plan.replace(old, old.replace("not yet migrated", f"migrated in commit {short}"))
    assert plan.count("target = follow-up issue. Status: not yet migrated.") == 1
    write("features/resources/split-resource-actions-hook.md", plan)
    commit("docs(resources): record the two migrated claims in the plan")
