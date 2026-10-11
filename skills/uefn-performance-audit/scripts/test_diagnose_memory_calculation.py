import unittest

from diagnose_memory_calculation import classify_text


MARKER = "Start Activity: LoadingNewContent - Cooking for client and server platforms"


class DiagnoseMemoryCalculationTests(unittest.TestCase):
    def test_ready_pregame_without_completed_activity_is_recovery_candidate(self):
        text = "\n".join(
            [
                MARKER,
                "Cooking for client platforms finished",
                "Cooking for server platforms finished",
                "Connection TIMED OUT",
                "SpatialGameplayActorLoadingStateUpdated: ESpatialLoadingState::Ready",
                "MemorySamplerStateChanged: EMemorySamplerState::Ready",
                "MinigameStateChanged: EFortMinigameState::PreGame",
            ]
        )
        out = classify_text(text)
        self.assertEqual(out["status"], "stuck_activity_recovery_candidate")
        self.assertIn("Cancel exactly once", out["action"])
        self.assertIn("Do not press Start Game", out["action"])

    def test_start_game_is_identified_as_normal_game(self):
        text = "\n".join(
            [
                MARKER,
                "MemorySamplerStateChanged: EMemorySamplerState::Ready",
                "MemorySamplerStateChanged: EMemorySamplerState::Idle",
                "MinigameStateChanged: EFortMinigameState::InProgress",
            ]
        )
        out = classify_text(text)
        self.assertEqual(out["status"], "normal_game_running")

    def test_ready_states_do_not_bypass_incomplete_cook(self):
        text = "\n".join(
            [
                MARKER,
                "Cooking for client platforms finished",
                "SpatialGameplayActorLoadingStateUpdated: ESpatialLoadingState::Ready",
                "MemorySamplerStateChanged: EMemorySamplerState::Ready",
                "MinigameStateChanged: EFortMinigameState::PreGame",
            ]
        )
        out = classify_text(text)
        self.assertEqual(out["status"], "sampler_ready_not_recoverable_yet")
        self.assertFalse(out["cook"]["server_finished"])

    def test_running_must_not_be_cancelled(self):
        out = classify_text(
            "\n".join(
                [MARKER, "MemorySamplerStateChanged: EMemorySamplerState::Initializing", "MemorySamplerStateChanged: EMemorySamplerState::InProgress"]
            )
        )
        self.assertEqual(out["status"], "running")
        self.assertIn("Do not click Cancel", out["action"])

    def test_terminal_result_wins_and_parses_values(self):
        text = "\n".join(
            [
                MARKER,
                "Calling UpdateContent ModuleVersion(2126)",
                "MemorySamplerStateChanged: EMemorySamplerState::InProgress",
                "MemoryTestResults: Result: FAILED",
                "MemoryTestResults: Highest Memory Usage: 235,336 / 100,000",
                "MemoryTestResults: Highest Memory Location:  X=20,800 Y=-24,000 Z=11,200",
                "MemoryTestResults: C:/Tmp/MemoryTestResults-TopResourcesBySize-2026.10.11-21.14.31.csv",
                "MemorySamplerStateChanged: EMemorySamplerState::Ready",
            ]
        )
        out = classify_text(text)
        self.assertEqual(out["status"], "complete")
        self.assertEqual(out["module_version"], 2126)
        self.assertEqual(out["terminal"]["highest_units"], 235336)
        self.assertEqual(out["terminal"]["location_xyz"], [20800, -24000, 11200])
        self.assertEqual(len(out["terminal"]["csv_names"]), 1)

    def test_last_attempt_isolated_from_an_older_terminal_result(self):
        old = "\n".join([MARKER, "MemoryTestResults: Result: SUCCESS", "MemoryTestResults: Highest Memory Usage: 1 / 100,000"])
        new = "\n".join([MARKER, "MemorySamplerStateChanged: EMemorySamplerState::Ready"])
        out = classify_text(old + "\n" + new)
        self.assertNotEqual(out["status"], "complete")

    def test_log_without_attempt_marker_is_waiting_or_unknown(self):
        text = "\n".join(
            [
                "LogInit: Display: Engine is initialized",
                "Connection TIMED OUT",
            ]
        )
        out = classify_text(text)
        self.assertEqual(out["status"], "waiting_or_unknown")
        self.assertFalse(out["attempt_marker_found"])


if __name__ == "__main__":
    unittest.main()
