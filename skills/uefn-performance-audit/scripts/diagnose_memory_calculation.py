#!/usr/bin/env python3
"""Classify a UEFN publish-memory calculation from the editor log.

Read-only. Reports one status for the latest memory-calculation attempt:
complete, running, stuck_activity_recovery_candidate, normal_game_running,
sampler_ready_not_recoverable_yet, or waiting_or_unknown. It never clicks
the editor. Observed on UEFN 42.30 (community workaround, not documented
by Epic). Follow the recovery steps in hosted get_skill('uefn-performance-audit')
section 'Stuck memory calculation' before any click.
"""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path
from typing import Any


ATTEMPT_MARKER = "Start Activity: LoadingNewContent - Cooking for client and server platforms"
STATE_RE = re.compile(r"MemorySamplerStateChanged: EMemorySamplerState::(\w+)")
SPATIAL_RE = re.compile(r"SpatialGameplayActorLoadingStateUpdated: ESpatialLoadingState::(\w+)")
MINIGAME_RE = re.compile(r"MinigameStateChanged:\s*EFortMinigameState::(\w+)")
HIGHEST_RE = re.compile(r"Highest Memory Usage:\s*([\d,]+)\s*/\s*([\d,]+)")
LOCATION_RE = re.compile(r"Highest Memory Location:\s*X=([\d,-]+)\s+Y=([\d,-]+)\s+Z=([\d,-]+)")
CSV_RE = re.compile(r"MemoryTestResults[^\r\n]*[/\\](MemoryTestResults-[^\r\n]+\.csv)")
MODULE_RE = re.compile(r"ModuleVersion\((\d+)\)")


def default_log_path() -> Path:
    local = os.environ.get("LOCALAPPDATA")
    if not local:
        raise RuntimeError("LOCALAPPDATA is not set; pass --log explicitly")
    return Path(local) / "UnrealEditorFortnite" / "Saved" / "Logs" / "UnrealEditorFortnite.log"


def read_tail(path: Path, max_bytes: int) -> tuple[str, bool]:
    size = path.stat().st_size
    offset = max(0, size - max_bytes)
    with path.open("rb") as stream:
        stream.seek(offset)
        data = stream.read()
    if offset:
        first_newline = data.find(b"\n")
        if first_newline >= 0:
            data = data[first_newline + 1 :]
    return data.decode("utf-8", errors="replace"), bool(offset)


def _last_group(pattern: re.Pattern[str], text: str) -> str | None:
    matches = list(pattern.finditer(text))
    return matches[-1].group(1) if matches else None


def classify_text(text: str, *, truncated: bool = False) -> dict[str, Any]:
    marker = text.rfind(ATTEMPT_MARKER)
    attempt = text[marker:] if marker >= 0 else text
    result_matches = list(re.finditer(r"MemoryTestResults:\s*Result:\s*(\w+)", attempt))
    highest_matches = list(HIGHEST_RE.finditer(attempt))
    location_matches = list(LOCATION_RE.finditer(attempt))
    # UpdateContent commonly logs ModuleVersion immediately before LoadingNewContent,
    # so search the retained tail rather than the marker-sliced attempt.
    module_matches = list(MODULE_RE.finditer(text))

    sampler = _last_group(STATE_RE, attempt)
    spatial = _last_group(SPATIAL_RE, attempt)
    minigame = _last_group(MINIGAME_RE, attempt)
    result = result_matches[-1].group(1) if result_matches else None

    terminal = bool(result_matches and highest_matches)
    complete_activity = "Complete Activity: LoadingNewContent" in attempt
    cook_client = "Cooking for client platforms finished" in attempt
    cook_server = "Cooking for server platforms finished" in attempt
    timed_out = "Connection TIMED OUT" in attempt

    if terminal:
        status = "complete"
        action = "Collect the new CSVs and pin them to this module/version; do not launch another calculation."
    elif sampler in {"Initializing", "InProgress"}:
        status = "running"
        action = "Wait. Do not click Cancel, Start Game, relaunch, or submit another calculation."
    elif (
        sampler == "Ready"
        and spatial == "Ready"
        and minigame == "PreGame"
        and cook_client
        and cook_server
        and not complete_activity
    ):
        status = "stuck_activity_recovery_candidate"
        action = (
            "Inspect the live editor first. If the only outstanding activity is the visible "
            "'Launching Memory Calculation...' toast, dismiss any 'Run Validation Fix-up?' prompt with "
            "Skip Fix-up, then click that toast's Cancel exactly once. Observe the log for "
            "MemorySamplerState Initializing -> InProgress. Do not press Start Game."
        )
    elif sampler == "Idle" and minigame in {"Setup", "Transitioning", "WaitingForCameras", "Warmup", "InProgress"}:
        status = "normal_game_running"
        action = (
            "The normal minigame displaced the sampler. End the game, wait for PreGame plus spatial/sampler Ready, "
            "then re-evaluate this same attempt; do not issue a duplicate upload."
        )
    elif sampler == "Ready":
        status = "sampler_ready_not_recoverable_yet"
        action = (
            "Keep observing until both cook platforms are terminal and the client is PreGame with spatial loading Ready, "
            "or a terminal/error state appears."
        )
    else:
        status = "waiting_or_unknown"
        action = "Keep observing the current operation. Do not infer failure from a beacon timeout alone."

    highest = highest_matches[-1] if highest_matches else None
    location = location_matches[-1] if location_matches else None
    return {
        "schema": "uefn.memory-calculation-diagnosis.v1",
        "status": status,
        "action": action,
        "attempt_marker_found": marker >= 0,
        "tail_was_truncated": truncated,
        "module_version": int(module_matches[-1].group(1)) if module_matches else None,
        "states": {"sampler": sampler, "spatial": spatial, "minigame": minigame},
        "cook": {"client_finished": cook_client, "server_finished": cook_server},
        "beacon_timeout_seen": timed_out,
        "loading_activity_completed": complete_activity,
        "terminal": {
            "result": result,
            "highest_units": int(highest.group(1).replace(",", "")) if highest else None,
            "limit_units": int(highest.group(2).replace(",", "")) if highest else None,
            "location_xyz": [int(location.group(i).replace(",", "")) for i in range(1, 4)] if location else None,
            "csv_names": sorted(set(CSV_RE.findall(attempt))),
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--log",
        type=Path,
        default=None,
        help=(
            "UnrealEditorFortnite.log path. On Windows the default is "
            r"%%LOCALAPPDATA%%\UnrealEditorFortnite\Saved\Logs\UnrealEditorFortnite.log"
        ),
    )
    parser.add_argument("--max-bytes", type=int, default=32 * 1024 * 1024, help="tail bytes to inspect")
    parser.add_argument("--json", action="store_true", help="emit compact JSON only")
    args = parser.parse_args()
    path = args.log or default_log_path()
    if not path.is_file():
        parser.error(f"log does not exist: {path}")
    text, truncated = read_tail(path, args.max_bytes)
    result = classify_text(text, truncated=truncated)
    if args.json:
        print(json.dumps(result, sort_keys=True))
    else:
        print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
