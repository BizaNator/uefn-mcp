using { /Fortnite.com/Devices }
using { /Verse.org/Simulation }
using { Core }

arena_device := class(creative_device):
    @editable
    StartButton:button_device = button_device{}

    @editable
    ScoreBoard:hud_message_device = hud_message_device{}

    Manager:score_manager = score_manager{}

    OnBegin<override>()<suspends>:void =
        StartButton.InteractedWithEvent.Subscribe(OnStartPressed)
        Manager.ScoreChangedEvent.Await()
        Print("arena started")

    OnStartPressed(Agent:agent):void =
        Manager.AddScore(DoubleIt(5))
        Width := Clamp(3, 0, 10)
        Thing().Refresh()
