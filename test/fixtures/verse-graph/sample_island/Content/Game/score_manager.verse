using { /Fortnite.com/Devices }
using { /Verse.org/Simulation }
using { Core }

score_manager := class:
    ScoreChangedEvent:event(int) = event(int){}
    var Score:int = 0
    Rules:round_rules = round_rules{}

    AddScore(Amount:int):void =
        set Score = Clamp(Score + Amount, 0, 1000)
        ScoreChangedEvent.Signal(Score)

    GetScore():int = Score
