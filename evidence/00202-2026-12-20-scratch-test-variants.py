"""Puts the variants checkout into one named state. Every edit is an exact replacement that must match once."""
import subprocess, sys, pathlib

HEAD = '87f6c2c03d18f3d88c5080bb9490f57bc15be33b'
BASE = '95459b3d60e5c3e107e0d1f06ac57f944abcf997'
KNIFE = 'skills/carve-github-issue/lib/knife.ts'
PANEL = 'skills/fix-github-issue/lib/panel.ts'
CALLBACKS = 'skills/fix-github-issue/lib/callbacks.ts'
APPRAISE = 'skills/appraise-github-issues/lib/appraise.ts'
SOURCES = [KNIFE, PANEL, CALLBACKS, APPRAISE]

def git(*args):
    subprocess.run(['git', *args], check=True)

def swap(path, old, new):
    text = pathlib.Path(path).read_text()
    assert text.count(old) == 1, f'{path}: expected one match, found {text.count(old)} of {old!r}'
    pathlib.Path(path).write_text(text.replace(old, new))

def pid_lines(name):
    return (f"  const cwd = join(k.ctx.runDir, `{name}-${{k.trunk}}-${{process.pid}}`);\n"
            "  rmSync(cwd, { recursive: true, force: true });\n"
            "  mkdirSync(cwd, { recursive: true });\n")

def fresh_line(name):
    return f"  const cwd = freshScratch(k.ctx, `{name}-${{k.trunk}}`);\n"

variant = sys.argv[1]
git('checkout', '-q', HEAD, '--', '.')
if variant == 'head':
    pass
elif variant == 'sources-at-base':
    git('checkout', '-q', BASE, '--', *SOURCES)
elif variant in ('knife-at-base', 'panel-at-base', 'callbacks-at-base', 'appraise-at-base'):
    git('checkout', '-q', BASE, '--', {'knife': KNIFE, 'panel': PANEL, 'callbacks': CALLBACKS, 'appraise': APPRAISE}[variant.split('-')[0]])
elif variant == 'carver-pid-path':
    swap(KNIFE, fresh_line('carve'), pid_lines('carve'))
elif variant == 'carve-confirmer-pid-path':
    swap(KNIFE, fresh_line('confirm-carve'), pid_lines('confirm-carve'))
elif variant == 'fresh-path-old-cleanup':
    # The base's control flow with only the allocation taken from the head: a fresh directory,
    # removed where the base removed it and nowhere else.
    git('checkout', '-q', BASE, '--', KNIFE, PANEL, APPRAISE)
    swap(KNIFE, pid_lines('carve'), fresh_line('carve'))
    swap(KNIFE, pid_lines('confirm-carve'), fresh_line('confirm-carve'))
    swap(KNIFE, "import { logTail, readResult, renderPrompt, runAgent } from '../../fix-github-issue/lib/agent.ts';",
         "import { freshScratch, logTail, readResult, renderPrompt, runAgent } from '../../fix-github-issue/lib/agent.ts';")
    swap(PANEL, "  const cwd = join(ctx.runDir, `panel-${issue}-${role}-${process.pid}`);\n"
                "  rmSync(cwd, { recursive: true, force: true });\n"
                "  mkdirSync(cwd, { recursive: true });\n"
                "  return cwd;\n",
                "  return freshScratch(ctx, `panel-${issue}-${role}`);\n")
    swap(PANEL, "import { readResult, renderPrompt, runAgent } from './agent.ts';",
                "import { freshScratch, readResult, renderPrompt, runAgent } from './agent.ts';")
    swap(APPRAISE, "  const cwd = join(ctx.runDir, `appraise-${issue.number}-${process.pid}`);\n"
                   "  rmSync(cwd, { recursive: true, force: true });\n"
                   "  mkdirSync(cwd, { recursive: true });\n",
                   "  const cwd = freshScratch(ctx, `appraise-${issue.number}`);\n")
else:
    sys.exit(f'unknown variant {variant}')
