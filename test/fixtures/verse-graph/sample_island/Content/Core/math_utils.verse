# Shared helpers. Generic fixture for the verse graph tests.
using { /Verse.org/Simulation }

Clamp(Value:int, Low:int, High:int):int =
    if (Value < Low) then Low else if (Value > High) then High else Value

DoubleIt<public>(Value:int):int = Value * 2

OrphanHelper(Value:int):int =
    Value + 1
