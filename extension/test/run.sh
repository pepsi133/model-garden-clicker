#!/bin/sh
# Runs every extension test with node. Usage: sh extension/test/run.sh
# Needs Node 22 or newer and jsdom under extension/test/node_modules: cd extension/test && npm install
# Exits non-zero when a file fails or when any check skipped (no recon dumps),
# unless MGC_ALLOW_SKIP=1 accepts the skips (the release workflow does).
set -u
cd "$(dirname "$0")" || exit 2
EXT=..
fail=0

echo "=== node --check on every extension .js file"
for f in $(find "$EXT" -name '*.js' -not -path '*/node_modules/*' | sort); do
  if node --check "$f"; then echo "ok   $f"; else echo "FAIL $f"; fail=1; fi
done

echo "=== the only Agree click path is clickAgreeGuarded"
# unguardedClick: defined once in dom.js, called once in actions.js, inside clickAgreeGuarded.
defs=$(grep -c 'D.unguardedClick = function' "$EXT/content/dom.js")
calls=$(grep -rn 'unguardedClick(' "$EXT" --include='*.js' --exclude-dir=node_modules --exclude-dir=test | grep -v 'D.unguardedClick = function' | grep -v '^\S*:\s*\*' | grep -v '//' | grep -v '"' )
ncalls=$(printf '%s\n' "$calls" | grep -c .)
inguard=$(awk '/A.clickAgreeGuarded = async function/,/^  };/' "$EXT/content/actions.js" | grep -c 'D.unguardedClick(')
agreeuses=$(grep -rn 'S.agreements.agreeButton()' "$EXT" --include='*.js' --exclude-dir=node_modules --exclude-dir=test | grep -c .)
agreeinguard=$(awk '/A.clickAgreeGuarded = async function/,/^  };/' "$EXT/content/actions.js" | grep -c 'S.agreements.agreeButton()')
printf '%s\n' "$calls"
if [ "$defs" = 1 ] && [ "$ncalls" = 1 ] && [ "$inguard" = 1 ] && [ "$agreeuses" = 1 ] && [ "$agreeinguard" = 1 ]; then
  echo "ok   unguardedClick defined once, called once, inside clickAgreeGuarded; agreeButton() consumed only there"
else
  echo "FAIL unguardedClick defs=$defs calls=$ncalls inGuard=$inguard agreeButton uses=$agreeuses inGuard=$agreeinguard"; fail=1
fi
echo "=== the only model-page Enable click path is clickEnableGuarded"
# enableClick: defined once in dom.js, called once in actions.js, inside
# clickEnableGuarded. D.click refuses the Enable wrapper, so no other path
# can reach the button (test/enable-no-form.cjs proves that refusal).
edefs=$(grep -c 'D.enableClick = function' "$EXT/content/dom.js")
ecalls=$(grep -rn 'enableClick(' "$EXT" --include='*.js' --exclude-dir=node_modules --exclude-dir=test | grep -v 'D.enableClick = function' | grep -v 'clickEnableGuarded' | grep -v '^\S*:\s*\*' | grep -v '//' | grep -v '"' )
necalls=$(printf '%s\n' "$ecalls" | grep -c .)
einguard=$(awk '/A.clickEnableGuarded = async function/,/^  };/' "$EXT/content/actions.js" | grep -c 'D.enableClick(')
egdefs=$(grep -c 'A.clickEnableGuarded = async function' "$EXT/content/actions.js")
egcalls=$(grep -rn 'await A.clickEnableGuarded(' "$EXT" --include='*.js' --exclude-dir=node_modules --exclude-dir=test | grep -c .)
eginhandler=$(awk '/A.handleModelPage = async function/,/^  };/' "$EXT/content/actions.js" | grep -c 'await A.clickEnableGuarded(')
printf '%s\n' "$ecalls"
if [ "$edefs" = 1 ] && [ "$necalls" = 1 ] && [ "$einguard" = 1 ] && [ "$egdefs" = 1 ] && [ "$egcalls" = 2 ] && [ "$eginhandler" = 2 ]; then
  echo "ok   enableClick defined once, called once, inside clickEnableGuarded; clickEnableGuarded called only by the model handler (two call sites: step-by-step and not)"
else
  echo "FAIL enableClick defs=$edefs calls=$necalls inGuard=$einguard; clickEnableGuarded defs=$egdefs calls=$egcalls inHandler=$eginhandler (want 1 1 1 1 2 2)"; fail=1
fi

# The md5 of each guard's body, printed on every run so anyone reading sees
# any edit to a guard. The baselines are recorded in docs/MAINTENANCE.md,
# each on its own labelled line ("agree guard md5 baseline", "enable guard
# md5 baseline"); a mismatch fails the run: a guard edit is named in its
# commit message and re-baselined there.
guard_md5() {
  awk "/A.$1 = async function/,/^  };/" "$EXT/content/actions.js" | { md5sum 2>/dev/null || md5 -q; } | cut -d' ' -f1
}
check_md5() { # $1 function, $2 label in MAINTENANCE.md
  got=$(guard_md5 "$1")
  want=$(sed -n "s/.*$2 md5 baseline: \`\([0-9a-f]\{32\}\)\`.*/\1/p" "$EXT/../docs/MAINTENANCE.md" | head -n 1)
  if [ -n "$want" ] && [ "$got" = "$want" ]; then echo "ok   guard md5 ($1): $got (matches the \"$2\" baseline in docs/MAINTENANCE.md)"
  else echo "FAIL guard md5 ($1): $got DIFFERS from the \"$2\" baseline ${want:-none} in docs/MAINTENANCE.md: name the guard edit in the commit message and re-baseline"; fail=1; fi
}
check_md5 clickAgreeGuarded "agree guard"
check_md5 clickEnableGuarded "enable guard"

# A test file whose checks skipped (the recon dumps under python/recon are
# gitignored, so on a fresh clone or in CI the dump-based proofs do not run)
# fails the run unless MGC_ALLOW_SKIP=1: a silent skip must never read as a
# pass. Each file's summary line reads "... (N passed, N failed, N skipped)".
allow_skip="${MGC_ALLOW_SKIP:-0}"
out=$(mktemp) || exit 2
reduced="" # suites that skipped checks (no dumps): named in the summary so a reduced CI run is visible
for t in models-json.cjs deep-link.cjs progress.cjs worker-harness.mjs compat.cjs content-guard.cjs main-loop.cjs dialog-step.cjs model-step.cjs enable-no-form.cjs questionnaire-step.cjs step-by-step.cjs selectors.cjs ui-pages.cjs e2e-mock.mjs; do
  echo "=== $t"
  node "$t" > "$out" 2>&1; rc=$?
  cat "$out"
  skipped=$(sed -n 's/.*, \([0-9][0-9]*\) skipped.*/\1/p' "$out" | tail -n 1)
  if [ "$rc" != 0 ]; then echo "FAIL $t"; fail=1
  elif [ -n "$skipped" ] && [ "$skipped" != 0 ]; then
    reduced="$reduced  $t ($skipped skipped)
"
    if [ "$allow_skip" = 1 ]; then echo "note $t: $skipped check(s) skipped, accepted because MGC_ALLOW_SKIP=1"
    else echo "FAIL $t: $skipped check(s) skipped (no recon dump of that shape under python/recon); set MGC_ALLOW_SKIP=1 to accept a run without the dumps"; fail=1
    fi
  fi
done
rm -f "$out"

echo "==="
# Name every suite that ran with checks skipped (dump-based proofs absent), so
# a reduced run (CI, a fresh clone) never looks like a full one in the log.
if [ -n "$reduced" ]; then
  echo "SUITES REDUCED (no recon dumps; dump-based checks skipped):"
  printf '%s' "$reduced"
  echo "The dump-independent suites (models-json.cjs, deep-link.cjs, progress.cjs, worker-harness.mjs, compat.cjs, enable-no-form.cjs, ui-pages.cjs) are never reduced; they ran in full above. e2e-mock.mjs needs Playwright, Chromium and openssl, and skips without them."
else
  echo "no suites reduced: every check ran (recon dumps present)"
fi
if [ "$fail" = 0 ]; then echo "ALL TEST FILES PASSED"; else echo "SOME TESTS FAILED"; fi
exit $fail
