#!/usr/bin/env python3
"""Tests for the canary verdict core.

Every fixture is a VERBATIM line shape captured from a live UEFN 41.30 box on
2026-07-30. That is not pedantry: a regex that silently never matches looks exactly
like "nothing was wrong", and the broker project lost real time to a two-number error regex
that never matched a four-number span while the fix-loop reported healthy.

    python client/test_canary_verdict.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from canary_verdict import (  # noqa: E402
    evaluate_log, gate_known_good, gate_known_bad, combine,
    PASS, FAIL, INDETERMINATE,
)

OURS = "Template_CharacterCamerasAndNPCs"
ROOT = r"C:\GameDev\UEFN\%s" % OURS

# --- verbatim fixtures ------------------------------------------------------
COMPILE_SUCCESS = ("[2026.07.30-20.15.30:209][327]LogSolLoadCompiler: Display: Global Verse "
                   "compile (incremental, 2 packages compiled in 2911.3 ms) finished: SUCCESS.")
COMPILE_FAILED = ("[2026.07.30-20.15.30:209][327]LogSolLoadCompiler: Display: Global Verse "
                  "compile (incremental, 1 packages compiled in 812.4 ms) finished: FAILED.")
NO_PACKAGES = ("[2026.07.30-19.48.34:100][700]LogSolLoadCompiler: Display: Global Verse "
               "compile finished: No packages found requiring compilation.")
DIGEST_OURS = ("[2026.07.30-20.15.30:471][327]LogSolaris: Display: Successfully wrote "
               "amalgamated digest: C:/Users/dev/AppData/Local/UnrealEditorFortnite/Saved/"
               "VerseProject/%s/Verse/Verse.digest.verse" % OURS)
DIGEST_BASE = ("[2026.07.30-19.48.34:269][700]LogSolaris: Display: Successfully wrote "
               "amalgamated digest: C:/Users/dev/AppData/Local/UnrealEditorFortnite/Saved/"
               "VerseProject/FortniteGame/Verse/Verse.digest.verse")
# Identical in BOTH the compiled and the nothing-ingested case -- the ambiguous signal.
VERSEBUILD_SUCCESS = "[2026.07.30-20.15.30:449][327]VerseBuild: SUCCESS -- Build complete."

failures = []


def eq(label, got, want):
    if got != want:
        failures.append("%s: got %r, want %r" % (label, got, want))
        print("  FAIL %s (got %r, want %r)" % (label, got, want))
    else:
        print("  ok   %s" % label)


def ev(text):
    return evaluate_log(ROOT, None, log_text=text)


print("the pinned regex matches the real line shapes")
r = ev("\n".join([DIGEST_OURS, COMPILE_SUCCESS]))
eq("SUCCESS parsed", r["verdict"], PASS)
eq("package count parsed", r["packages"], 2)
eq("compiled flag set", r["compiled"], True)
eq("identity proven", r["identity_ok"], True)
# The match excludes the trailing period, so check containment, not endswith.
eq("evidence is the verbatim compile substring", r["evidence_line"] in COMPILE_SUCCESS, True)
eq("evidence carries the package count and result",
   "2 packages compiled" in r["evidence_line"] and r["evidence_line"].endswith("SUCCESS"), True)
eq("FAILED parsed", ev("\n".join([DIGEST_OURS, COMPILE_FAILED]))["verdict"], FAIL)

print("\nTHE TRAP: bare `VerseBuild: SUCCESS` must never read as a compile")
r = ev("\n".join([DIGEST_OURS, VERSEBUILD_SUCCESS, NO_PACKAGES]))
eq("not_ingested -> INDETERMINATE", r["verdict"], INDETERMINATE)
eq("not_ingested -> compiled False", r["compiled"], False)
eq("not_ingested -> 0 packages", r["packages"], 0)
eq("reason names not_ingested", r["reason"], "not_ingested")
eq("known-good gate rejects it", gate_known_good(r)[0], INDETERMINATE)
eq("known-bad gate rejects it too", gate_known_bad(r)[0], INDETERMINATE)

print("\nidentity and compiled are ORTHOGONAL and separately asserted")
r = ev("\n".join([DIGEST_BASE, COMPILE_SUCCESS]))
eq("stranger's log: identity_ok False", r["identity_ok"], False)
eq("stranger's log: verdict INDETERMINATE", r["verdict"], INDETERMINATE)
eq("stranger's log fails the known-good gate", gate_known_good(r)[0], INDETERMINATE)

r = ev("\n".join([DIGEST_OURS, NO_PACKAGES]))
eq("ours but nothing compiled: identity_ok True", r["identity_ok"], True)
eq("ours but nothing compiled: compiled False", r["compiled"], False)
eq("...and still fails the known-good gate", gate_known_good(r)[0], INDETERMINATE)

print("\ngates")
good = ev("\n".join([DIGEST_OURS, COMPILE_SUCCESS]))
bad = ev("\n".join([DIGEST_OURS, COMPILE_FAILED]))
eq("known-good on a real SUCCESS", gate_known_good(good)[0], PASS)
eq("known-bad on a real FAILURE", gate_known_bad(bad)[0], PASS)
eq("RUBBER STAMP: known-bad on SUCCESS", gate_known_bad(good)[0], FAIL)
eq("known-good on a FAILURE", gate_known_good(bad)[0], FAIL)

print("\ncombine -- INDETERMINATE never satisfies the gate")
eq("PASS + PASS", combine(PASS, PASS), ("HEALTHY", True))
eq("FAIL known-bad dominates", combine(FAIL, PASS), ("RUBBER_STAMP", False))
eq("INDETERMINATE + PASS", combine(INDETERMINATE, PASS), ("INDETERMINATE", False))
eq("PASS + INDETERMINATE", combine(PASS, INDETERMINATE), ("INDETERMINATE", False))

print("\nunreadable log counts as not-ours")
r = evaluate_log(ROOT, os.path.join(os.path.dirname(__file__), "does_not_exist.log"))
eq("missing log -> INDETERMINATE", r["verdict"], INDETERMINATE)
eq("missing log -> identity False", r["identity_ok"], False)

print()
if failures:
    print("FAIL - %d assertion(s)" % len(failures))
    sys.exit(1)
print("PASS - canary verdict core holds against verbatim 41.30 log shapes")
