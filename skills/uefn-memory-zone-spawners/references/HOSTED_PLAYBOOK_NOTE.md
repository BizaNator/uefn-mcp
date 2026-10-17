# Note for the hosted playbook (uefnmcp.com skill pack)

This client skill ships scripts and templates only. A hosted playbook (`uefn-memory-zone-spawners`, or a section of
`uefn-performance-audit`) should add:
1. A decision table: placed SG static -> HISM bake; SG with Verse/interaction -> zone spawner; building -> shell +
   door prop + volume interior; device @editable with a Verse-constructed asset default -> lazy creation.
2. The measured rules as KB entries: Assets is charged by placed saved data, not Verse code; unset optionals are free;
   placed SG cannot use data layers; spawned SG is not charged; Unloaded data layer tagged actors are free.
3. The open question (why `_Verse` stays charged by many placed devices on a large map) as tracked, not answered.
4. Before/after evidence slots fed by `parse_memcalc_summary.py` JSON so islands can compare runs.
5. Epic doc links for the memory calculation and Scene Graph prefabs, refreshed per UEFN release.
