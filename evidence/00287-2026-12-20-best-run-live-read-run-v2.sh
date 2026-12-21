#!/usr/bin/env bash
# best-run-live-read-run-v2.sh <checkout> <case letters>: runs best-run-live-read-v2.ts from the checkout for the named cases.
set -u
CHECKOUT=$(cd "$1" && pwd -P); CASES=$2
S=$(cd "$(dirname "$0")" && pwd -P)/00287-2026-12-20-best-run-live-read-v2.ts
IDLE='expo,simiancraft-banana-bot,codecov,claude'
{
echo "best-run-live-read v2: the checkout's awaitGreenChecks against real pull request heads"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
gh --version | head -1
echo "bun $(bun --version)"
echo "captured: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "Every call to GitHub below is a read (gh pr view, gh api GET). The checkout prints as <checkout>."
run() { (cd "$CHECKOUT" && NO_COLOR=1 bun run "$S" "$@" 2>&1); echo "exit code: $?"; }
case_() { case "$CASES" in *"$1"*) return 0 ;; *) return 1 ;; esac; }
case_ A && { echo; echo "=== A. this repository, two passing runs under one name"; run simiancraft/simiancraft-skills 286 eaf3397f88cebaa814e66d3bba4c9541895a597f 'Lint, Typecheck, Test' "$IDLE"; }
case_ B && { echo; echo "=== B. this repository, a skipped run and a passing run under one name"; run simiancraft/simiancraft-skills 285 8c50af0d31e7bc0b71c74b5e2ab0780a66792bbe 'Lint, Typecheck, Test' "$IDLE"; }
case_ C && { echo; echo "=== C. a public repository, a failed run and a passing run under one name"; run vitejs/vite 24536 19731f80edee2f113c9729cbc721f3085ca8448f 'Semantic Pull Request'; }
case_ D && { echo; echo "=== D. a public repository, a failed and a passing run under one build name, other names doubled"; run vitejs/vite 24443 0db17aafd9d6ab0815bba6c04c97faa0ddfef263 'Build&Test: node-26, macos-latest'; }
case_ E && { echo; echo "=== E. a public repository, a passing run and a failed run under one name"; run apache/airflow 75982 5205e89737e1c3a3817db89a70b7dcdbcb2ec554 'CI passed'; }
case_ F && { echo; echo "=== F. control: a public repository, a failed run and no passing run under that name"; run vitejs/vite 24522 0391537dd2e495f0accc8cc3f0b0f521c2e5ace4 'Build&Test: node-26, windows-latest'; }
case_ G && { echo; echo "=== G. case D again, with the four apps its refusal named passed as idle apps"; run vitejs/vite 24443 0db17aafd9d6ab0815bba6c04c97faa0ddfef263 'Build&Test: node-26, macos-latest' 'renovate,vercel,cloudflare-workers-and-pages,graphite-app'; }
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g"
