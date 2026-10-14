# No using { Core } here, so the Clamp call below has two equal candidates.
using { /Fortnite.com/Devices }

spawn_controller := class(creative_device):
    @editable
    Arena:arena_device = arena_device{}

    OnBegin<override>()<suspends>:void =
        Limit := Clamp(1, 2, 3)
