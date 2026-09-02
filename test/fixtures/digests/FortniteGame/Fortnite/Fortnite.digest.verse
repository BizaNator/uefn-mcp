# Copyright Epic Games, Inc. All Rights Reserved.
#################################################
# Generated Digest of Verse API
# DO NOT modify this manually!
# Generated from build: ++Fortnite+Release-41.30-CL-55979764
#################################################

# Module import path: /Fortnite.com/Devices
Devices<public> := module {
  button_device<native><public> := class<final>(creative_device) {
    PressedEvent<public>: listenable(agent) = external {}
    Interact<public>()<transacts>: void = external {}
  }

  trigger_device<native><public> := class<final>(creative_device) {
    TriggeredEvent<public>: listenable(agent) = external {}
  }
}

# Module import path: /Fortnite.com/AI
AI<public> := module {
  MakeNavigationTarget<native><public>(Agent: agent): navigation_target
}
