using { /UnrealEngine.com/Temporary/UI }

# Second Clamp on purpose: callers outside UI/ and Core/ see two candidates.
Clamp(Value:float, Low:float, High:float):float =
    if (Value < Low) then Low else High

hud_view := class:
    Manager:score_manager = score_manager{}
    Show():void =
        Manager.GetScore()
