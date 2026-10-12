#!/usr/bin/env python3
"""Canary verdict core -- the single implementation, shared with an earlier broker.

Deliberately Python and not PowerShell: the compile broker consumes this same
core, and one implementation with no drift beats two that agree until they don't.
`doctor.ps1` and `scripts/canary.mjs` both CALL this; neither reimplements it.

WHAT THIS IS FOR
----------------
Port ownership and process liveness test ARM-NESS. They cannot detect a stack that is
alive but not doing any work -- an editor/worker gate-directory mismatch keeps every
port open and every process up while jobs hang to timeout with nothing in any log.
So verify OUTPUT: feed the stack source whose CORRECT answer is a compile FAILURE.

    known-bad  returns FAIL -> honest, it really is compiling
    known-bad  returns PASS -> rubber stamp -> QUARANTINE, no real work

THE TRAP THIS IS SHAPED AROUND
------------------------------
`VerseBuild: SUCCESS -- Build complete.` is emitted IDENTICALLY whether packages were
compiled or nothing was ingested at all. A known-good half that greps for SUCCESS
therefore passes on an editor that compiled nothing -- the canary inherits the very bug
it exists to catch. Positive-pass gating does not save you when the positive signal is
the ambiguous one.

Hence `identity_ok` and `compiled` are SEPARATE fields and the known-good half asserts
BOTH, plus `packages >= 1`. A caller cannot collapse them into one boolean.

TRI-STATE, NEVER BOOLEAN
------------------------
PASS / FAIL / INDETERMINATE. Unknown, unreadable, `not_ingested`, or unprovable identity
are INDETERMINATE and must NOT satisfy the gate. Absence of failure is not a pass.
`not_ingested` in particular means "not yet" -- UEFN only ingests a just-written .verse
after a SAVE, so reading too early sees the empty case. Mapping it to either pass or
fail produces a false verdict in BOTH directions.
"""
import argparse
import json
import os
import re
import sys

# --- Lifted VERBATIM from the broker project client/compile_worker.py:365-368 -------------
# Production code, proven against real logs. Do not "improve" it.
# A bare `VerseBuild: SUCCESS` never matches this, which is exactly the property
# needed given that line is identical in the nothing-compiled case.
_NO_PACKAGES = "No packages found requiring compilation"
_VERDICT_RE = re.compile(
    r"Global Verse compile \([^)]*?(\d+) packages compiled[^)]*\) "
    r"finished: (SUCCESS|FAILED)")

# Instance identity: a real build of project X writes digests under
#   .../Saved/VerseProject/<X>/...
# while an editor that only ever loaded the base game writes VerseProject/FortniteGame.
# Newest-by-mtime answers "written most recently", NOT "built our project".
_DIGEST_RE = re.compile(r"VerseProject[/\\]([A-Za-z0-9_.\-]+)[/\\]")

PASS = "PASS"
FAIL = "FAIL"
INDETERMINATE = "INDETERMINATE"


def project_name_from_root(project_root):
    """Everything derives from the ONE root. Two settable paths that must agree is a
    bug generator, so the project name is derived, never separately configured."""
    if not project_root:
        return None
    # Split on BOTH separators explicitly. os.path.basename is platform-dependent: on
    # POSIX it does not treat "\" as a separator, so a Windows project root arrives back
    # as the ENTIRE string, identity can never prove, and every verdict degrades to
    # INDETERMINATE.
    #
    # That is not a cosmetic portability nit. This module is Python precisely so
    # the broker project can lift it into their broker, and that broker runs on LINUX -- where
    # the bug would install a gate that is permanently red on a healthy fleet. An
    # always-red gate gets ignored, which is a rubber-stamp by a different route: the
    # exact failure this whole file exists to prevent.
    #
    # Caught by a sibling project running the suite on a clean Linux checkout: FAIL, 9
    # assertions. Windows-only CI would never have seen it.
    return re.split(r"[\\/]", str(project_root).rstrip("/\\"))[-1]


def evaluate_log(project_root, log_path, log_text=None):
    """Pure verdict function. No side effects, no I/O when `log_text` is supplied.

    Returns a dict with SEPARATE, non-collapsible fields:
      identity_ok   : this log provably belongs to a build of OUR project
      compiled      : a compile provably occurred (>=1 package)
      packages      : how many packages compiled (0 when none/unknown)
      verdict       : PASS / FAIL / INDETERMINATE
      evidence_line : the verbatim line the verdict rests on
    """
    name = project_name_from_root(project_root)

    if log_text is None:
        try:
            with open(log_path, "r", encoding="utf-8", errors="replace") as fh:
                log_text = fh.read()
        except OSError as exc:
            # Unreadable counts as not-ours: never guess.
            return {
                "identity_ok": False,
                "compiled": False,
                "packages": 0,
                "verdict": INDETERMINATE,
                "evidence_line": None,
                "project_name": name,
                "reason": "log-unreadable: %s" % (exc,),
            }

    projects = set(_DIGEST_RE.findall(log_text))
    identity_ok = bool(name) and name in projects

    match = None
    for m in _VERDICT_RE.finditer(log_text):
        match = m  # last one wins: the most recent compile in the log
    not_ingested = _NO_PACKAGES in log_text

    if match:
        packages = int(match.group(1))
        compiled = packages >= 1
        verdict = PASS if match.group(2) == "SUCCESS" else FAIL
        evidence = match.group(0)
        reason = "compile-observed"
    elif not_ingested:
        # A retry, NOT a pass. UEFN had nothing to compile -- most often because the
        # file was written but never saved, so the editor never ingested it.
        packages, compiled, verdict, evidence = 0, False, INDETERMINATE, _NO_PACKAGES
        reason = "not_ingested"
    else:
        packages, compiled, verdict, evidence = 0, False, INDETERMINATE, None
        reason = "no-compile-line"

    if not identity_ok:
        # Identity is a precondition for any verdict at all: reading a result out of
        # another instance's log is exactly the rubber stamp being hunted.
        verdict = INDETERMINATE
        reason = "identity-unproven (log shows: %s)" % (", ".join(sorted(projects)) or "nothing",)

    return {
        "identity_ok": identity_ok,
        "compiled": compiled,
        "packages": packages,
        "verdict": verdict,
        "evidence_line": evidence,
        "project_name": name,
        "projects_seen": sorted(projects),
        "reason": reason,
    }


def gate_known_good(result):
    """Known-good passes ONLY on identity_ok AND packages >= 1 AND SUCCESS.

    All three, separately. `VerseBuild: SUCCESS` is ambiguous between "compiled fine"
    and "compiled nothing", so SUCCESS alone is not evidence of anything.
    """
    ok = result["identity_ok"] and result["packages"] >= 1 and result["verdict"] == PASS
    if ok:
        return PASS, "known-good compiled %d package(s) and SUCCEEDED, provably on %s" % (
            result["packages"], result["project_name"])
    if result["verdict"] == FAIL:
        return FAIL, "known-good FAILED to compile -- the stack is broken (not a rubber stamp, still not healthy)"
    return INDETERMINATE, "known-good unproven: %s" % (result["reason"],)


def gate_known_bad(result):
    """Known-bad passes ONLY on a provably-ours, provably-observed FAILURE."""
    if result["identity_ok"] and result["verdict"] == FAIL:
        return PASS, "known-bad correctly FAILED -- the compiler really ran and rejected it"
    if result["identity_ok"] and result["verdict"] == PASS:
        return FAIL, ("RUBBER STAMP: source that MUST NOT compile reported SUCCESS "
                      "(%d package(s)). The stack is not actually compiling." % (result["packages"],))
    return INDETERMINATE, "known-bad unproven: %s" % (result["reason"],)


def combine(known_bad_state, known_good_state):
    """Healthy requires BOTH halves to positively pass. INDETERMINATE never satisfies
    the gate -- the reviewer asked specifically that this rule not be softened."""
    if known_bad_state == PASS and known_good_state == PASS:
        return "HEALTHY", True
    if known_bad_state == FAIL:
        return "RUBBER_STAMP", False
    return "INDETERMINATE", False


def main(argv=None):
    ap = argparse.ArgumentParser(description="Canary verdict core (shared with the broker project broker).")
    ap.add_argument("--project-root", required=True, help="UEFN project root (project name is derived from it)")
    ap.add_argument("--log", required=True, help="editor log path to read the verdict from")
    ap.add_argument("--expect", choices=["good", "bad"], required=True,
                    help="which canary half this log should reflect")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    args = ap.parse_args(argv)

    result = evaluate_log(args.project_root, args.log)
    state, detail = (gate_known_good(result) if args.expect == "good" else gate_known_bad(result))
    out = dict(result, gate=state, detail=detail, expected=args.expect)

    if args.json:
        print(json.dumps(out, indent=2))
    else:
        print("identity_ok   : %s" % result["identity_ok"])
        print("compiled      : %s (%d package(s))" % (result["compiled"], result["packages"]))
        print("verdict       : %s" % result["verdict"])
        print("evidence      : %s" % (result["evidence_line"] or "<none>"))
        print("gate (%-4s)   : %s -- %s" % (args.expect, state, detail))

    # 0 only on a positive pass. INDETERMINATE must not satisfy the gate.
    return 0 if state == PASS else 1


if __name__ == "__main__":
    sys.exit(main())
