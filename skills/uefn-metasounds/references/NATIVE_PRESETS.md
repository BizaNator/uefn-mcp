# Native presets: API and evidence

Use local run_editor_python with the existing responsive editor. Script globals: CONFIG_PATH (absolute manifest), APPLY false for inspection or true for writes, optional RECEIPT. Retain unfinished operations; do not replay a timeout.

```json
{
  "mount": "/YourIsland",
  "parent": "/Metasound/DefaultAssets/Sources/MSS_PlayRandom_Oneshot",
  "author": "Your studio",
  "cues": [{
    "asset": "/YourIsland/Audio/MSS_Click",
    "wave": "/YourIsland/Audio/SW_Click",
    "float_inputs": {"PitchBase": 0, "PitchRandomSpread": 0, "VolumeBase": 0, "VolumeRandomSpread": 0}
  }]
}
```

Parent path confirmed on UEFN 6.0, 2026-10-04. Inspect the actual loop parent instead of deriving its path. One-shot exposes Sounds (WaveAsset:Array), PitchBase, PitchRandomSpread, VolumeBase, VolumeRandomSpread and UE.Source.OnPlay. PitchBase/VolumeBase defaults are 0; volume uses Decibels to Linear Gain. Different templates may use different units.

Confirmed APIs: MetaSoundBuilderSubsystem creates object-array/float literals. **MetaSoundEditorSubsystem**, not BuilderSubsystem, owns find_or_begin_building(asset), returning builder/result. convert_to_preset(parent) and set_graph_input_default(name,literal) return MetaSoundBuilderResult; require SUCCEEDED. root_metasound_document.export_text() reads actual preset template/Parent/overrides. Save only affected packages.

UEFN-632 exercised conversion of two existing Carnival UI assets, retaining paths and assigning each its finite wave, zero spread and neutral pitch/gain. Registered validation returned 2 valid, 0 invalid, 0 warnings; ValkyrieValidator_MetaSound checked both. Full cook/upload/listening remain separate. New creation via create_source_preset_builder/build_to_asset is API-based and **not exercised by this repair**. Other parent/parameter combinations require verification.

Project wave generation, ownership, private devices and profiles remain beside their consuming assets. Checked project copies must record this canonical script version/hash. Stock authoring can retain its arbitrary graph recipe; never use that recipe to reconstruct shipping UEFN graphs.

Registered validator receipt: [UEFN_632_VALIDATION.json](UEFN_632_VALIDATION.json). It includes the native repair receipt hash and per-validator statistics.
