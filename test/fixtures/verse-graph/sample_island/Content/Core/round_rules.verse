using { /Verse.org/Simulation }
using { Game }

round_rules := class:
    MaxRounds:int = 5

    # Deliberate back edge into Game/ to form a folder cycle.
    WinnerScore(Manager:score_manager):int =
        Manager.GetScore()
