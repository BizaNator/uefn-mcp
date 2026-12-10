# Epic MCP tool inventory

Observed 2026-11-06T15:38:49.958210+00:00; 6.0.0-59596594+++Fortnite+Release-43.00; PID 94444.
Project/world paths and dirty-package envelopes are omitted; complete private capture receipts remain with the capture owner and are pinned by original-receipt hashes.

**56 toolsets / 826 tools.** This is a captured registry, not proof of current availability or successful execution.

Use `get_epic_tool_catalog` to search names/descriptions, page through every entry, or request exact input/output schemas and split `call_tool` descriptors. Execution remains on `call_epic_mcp`; this catalog executes nothing.

Native access modes are retained exactly. In particular, a tool named Get/List may be marked `execute`.

The JSON catalog contains every exact native schema. Raw registry and top-level tools/list receipts are retained beside it and pinned by SHA-256 in provenance.

| Category | Tools |
|---|---:|
| audio | 9 |
| cinematics | 279 |
| devices | 12 |
| materials | 39 |
| niagara | 54 |
| objects | 6 |
| other | 247 |
| pcg | 31 |
| profiling | 25 |
| scene-capture | 8 |
| scene-graph | 23 |
| scripting | 9 |
| sessions | 9 |
| ui | 75 |

Documented but absent from this snapshot: IK Retargeter. No exact missing RPC name is invented.

## Top-level discovery and dispatch

| Exact MCP name | Description |
|---|---|
| `list_toolsets` | List all available toolsets with names and descriptions. |
| `describe_toolset` | Get detailed information about a toolset including all tool names, descriptions, and input schemas. |
| `call_tool` | Call a tool by name. Provide toolset_name to call a toolset tool, or omit it to call a top-level MCP tool. Use list_toolsets and describe_toolset to discover available tools and their input schemas. |

These three MCP entrypoints dispatch the 826 toolset tools below. Their exact input schemas are retained in the JSON catalog.

## Complete toolset inventory

### AIAssistantEditor.AIAssistantToolset

2 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `AIAssistantEditor.AIAssistantToolset.GetDockedContext` | read | none |
| `AIAssistantEditor.AIAssistantToolset.GetProjectContext` | read | none |

### animation_toolset.toolsets.conditions.SequencerConditionTools

9 tools; category `cinematics`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `animation_toolset.toolsets.conditions.SequencerConditionTools.clear_section_condition` | write | `section` |
| `animation_toolset.toolsets.conditions.SequencerConditionTools.clear_track_condition` | write | `track` |
| `animation_toolset.toolsets.conditions.SequencerConditionTools.clear_track_row_condition` | write | `track`, `row_index` |
| `animation_toolset.toolsets.conditions.SequencerConditionTools.get_section_condition` | read | `section` |
| `animation_toolset.toolsets.conditions.SequencerConditionTools.get_track_condition` | read | `track` |
| `animation_toolset.toolsets.conditions.SequencerConditionTools.get_track_row_condition` | read | `track`, `row_index` |
| `animation_toolset.toolsets.conditions.SequencerConditionTools.set_section_condition` | write | `section`, `condition_class` |
| `animation_toolset.toolsets.conditions.SequencerConditionTools.set_track_condition` | write | `track`, `condition_class` |
| `animation_toolset.toolsets.conditions.SequencerConditionTools.set_track_row_condition` | write | `track`, `row_index`, `condition_class` |

### animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools

71 tools; category `cinematics`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.add_layer_from_selection` | write | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.bake_space` | write | `sequence`, `control_rig_asset_path`, `control_names`, `start_frame`, `end_frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.bake_to_control_rig` | write | `sequence`, `binding`, `control_rig_asset_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.blend_values_on_selected` | write | `sequence`, `operation`, `blend_value` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.clear_selection` | write | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.collapse_anim_layers` | write | `sequence`, `control_rig_asset_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.delete_anim_layer` | write | `index` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.delete_space` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.duplicate_anim_layer` | write | `index` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.find_or_create_track` | write | `sequence`, `binding`, `control_rig_asset_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.frame_selection` | write | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_actor_transform_at_frame` | read | `sequence`, `actor_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_anim_layers` | read | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_anim_mode_gizmo_scale` | read | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_anim_mode_hide_manips` | read | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_anim_mode_hierarchy` | read | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_anim_mode_local_spaces` | read | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_anim_mode_nulls` | read | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_anim_mode_only_rig_sel` | read | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_bool` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_control_rigs` | read | `sequence` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_controls_info` | read | `sequence`, `control_rig_asset_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_controls_mask` | read | `section`, `control_name` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_euler_transform` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_float` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_int` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_position` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_priority_order` | read | `sequence`, `control_rig_asset_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_rotator` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_scale` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_selected_controls` | read | `sequence`, `control_rig_asset_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_transform` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_vector2d` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.get_world_transform` | read | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.hide_all_controls` | write | `section` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.import_fbx_to_rig` | write | `sequence`, `control_rig_asset_path`, `import_file_path`, `selected_controls` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.is_fk_control_rig` | read | `sequence`, `control_rig_asset_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.is_layered_control_rig` | read | `sequence`, `control_rig_asset_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.key_controls` | write | `section`, `control_names` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.key_controls_at_frames` | write | `section`, `control_names`, `frames` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.load_anim_into_rig` | write | `cr_section`, `anim_sequence_path` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.merge_anim_layers` | write | `indices` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.mirror_selected_controls` | write | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.move_space` | write | `sequence`, `control_rig_asset_path`, `control_name`, `old_frame`, `new_frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.reorder_anim_layers` | write | `old_index`, `new_index` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.select_control` | write | `sequence`, `control_rig_asset_path`, `control_name` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.select_mirrored_controls` | write | none |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_anim_mode_gizmo_scale` | write | `scale` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_anim_mode_hide_manips` | write | `hide` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_anim_mode_hierarchy` | write | `enabled` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_anim_mode_local_spaces` | write | `enabled` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_anim_mode_nulls` | write | `enabled` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_anim_mode_only_rig_sel` | write | `only_rig` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_bool` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame`, `value` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_controls_mask` | write | `section`, `control_names`, `visible` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_euler_transform` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_float` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame`, `value` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_int` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame`, `value` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_layered_mode` | write | `sequence`, `control_rig_asset_path`, `is_layered` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_position` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_priority_order` | write | `sequence`, `control_rig_asset_path`, `order` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_rotator` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_scale` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_space` | write | `sequence`, `control_rig_asset_path`, `control_name`, `space_type`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_transform` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_vector2d` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.set_world_transform` | write | `sequence`, `control_rig_asset_path`, `control_name`, `frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.show_all_controls` | write | `section` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.snap_control_rig` | write | `sequence`, `control_rig_asset_path`, `control_names`, `target_actor_name`, `start_frame`, `end_frame` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.tween_control_rig` | write | `sequence`, `control_rig_asset_path`, `tween_value` |
| `animation_toolset.toolsets.controlrig_sequencer.SequencerControlRigTools.zero_transforms` | write | none |

### animation_toolset.toolsets.custom_bindings.SequencerCustomBindingTools

7 tools; category `cinematics`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `animation_toolset.toolsets.custom_bindings.SequencerCustomBindingTools.convert_to_custom_binding` | write | `binding`, `binding_type_class` |
| `animation_toolset.toolsets.custom_bindings.SequencerCustomBindingTools.convert_to_possessable` | write | `binding` |
| `animation_toolset.toolsets.custom_bindings.SequencerCustomBindingTools.convert_to_spawnable` | write | `binding` |
| `animation_toolset.toolsets.custom_bindings.SequencerCustomBindingTools.get_custom_binding_objects` | read | `binding` |
| `animation_toolset.toolsets.custom_bindings.SequencerCustomBindingTools.get_custom_binding_type` | read | `binding` |
| `animation_toolset.toolsets.custom_bindings.SequencerCustomBindingTools.get_custom_bindings_of_type` | read | `binding_type_class` |
| `animation_toolset.toolsets.custom_bindings.SequencerCustomBindingTools.save_default_spawnable_state` | write | `binding` |

### animation_toolset.toolsets.import_export.SequencerImportExportTools

5 tools; category `cinematics`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `animation_toolset.toolsets.import_export.SequencerImportExportTools.export_anim_sequence` | write | `world`, `sequence`, `anim_sequence`, `binding` |
| `animation_toolset.toolsets.import_export.SequencerImportExportTools.get_linked_anim_sequences` | read | `sequence` |
| `animation_toolset.toolsets.import_export.SequencerImportExportTools.get_linked_level_sequence` | read | `anim_sequence` |
| `animation_toolset.toolsets.import_export.SequencerImportExportTools.import_fbx` | write | `world`, `sequence`, `bindings`, `import_settings`, `fbx_file_path` |
| `animation_toolset.toolsets.import_export.SequencerImportExportTools.link_anim_sequence` | write | `sequence`, `anim_sequence`, `binding` |

### animation_toolset.toolsets.keyframing.SequencerKeyframingTools

22 tools; category `cinematics`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.add_key_bool` | write | `section`, `channel_name`, `frame`, `value` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.add_key_float` | write | `section`, `channel_name`, `frame`, `value` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.add_key_integer` | write | `section`, `channel_name`, `frame`, `value` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.add_key_string` | write | `section`, `channel_name`, `frame`, `value` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.bake_channel_keys` | read | `section`, `channel_name`, `start_frame`, `end_frame` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.close_curve_editor` | write | none |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.curve_editor_empty_selection` | write | none |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.curve_editor_select_keys` | write | `channel`, `indices` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.get_channel_names` | read | `section` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.get_curve_editor_selected_keys` | read | `channel` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.get_default_value` | read | `section`, `channel_name` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.get_keys` | read | `section`, `channel_name` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.get_keys_by_index` | read | `section`, `channel_name`, `indices` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.get_selected_channels` | read | none |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.get_selected_key_channels` | read | none |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.is_curve_editor_open` | read | none |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.is_curve_shown` | read | `channel` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.open_curve_editor` | write | none |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.remove_key_at_frame` | write | `section`, `channel_name`, `frame` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.select_channels` | write | `channels` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.set_default_value` | write | `section`, `channel_name`, `value` |
| `animation_toolset.toolsets.keyframing.SequencerKeyframingTools.show_curve` | write | `channel`, `show` |

### animation_toolset.toolsets.outliner.SequencerOutlinerTools

22 tools; category `cinematics`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.expand_all_outliner_nodes` | write | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_deactivated_nodes` | read | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_locked_nodes` | read | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_muted_nodes` | read | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_node_label` | read | `node` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_outliner_children` | read | `node` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_outliner_paths` | read | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_outliner_selection` | read | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_outliner_tree` | read | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_pinned_nodes` | read | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_sections_for_nodes` | write | `nodes` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.get_soloed_nodes` | read | none |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.is_node_expanded` | read | `node` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.is_node_expanded_by_path` | read | `path` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.set_node_deactivated` | write | `nodes`, `deactivated` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.set_node_expanded` | write | `nodes`, `expanded` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.set_node_locked` | write | `nodes`, `locked` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.set_node_muted` | write | `nodes`, `muted` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.set_node_pinned` | write | `nodes`, `pinned` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.set_node_solo` | write | `nodes`, `soloed` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.set_nodes_expanded_by_path` | write | `paths`, `expanded` |
| `animation_toolset.toolsets.outliner.SequencerOutlinerTools.set_outliner_selection` | write | `nodes` |

### animation_toolset.toolsets.sequencer.SequencerTools

143 tools; category `cinematics`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `animation_toolset.toolsets.sequencer.SequencerTools.add_actors` | write | `actors` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_actors_by_name` | write | `actor_names` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_actors_to_binding` | write | `actors`, `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_binding_to_folder` | write | `folder`, `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_event_repeater_section` | write | `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_event_trigger_section` | write | `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_marked_frame` | write | `sequence`, `frame` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_root_folder` | write | `sequence`, `name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_section` | write | `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_spawnable_from_class` | write | `sequence`, `actor_class_path` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_spawnable_from_instance` | write | `sequence`, `obj` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_track_to_binding` | write | `binding`, `track_type` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_track_to_folder` | write | `folder`, `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.add_track_to_sequence` | write | `sequence`, `track_type` |
| `animation_toolset.toolsets.sequencer.SequencerTools.bake_transform` | write | `bindings` |
| `animation_toolset.toolsets.sequencer.SequencerTools.close_sequence` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.copy_bindings` | write | `bindings` |
| `animation_toolset.toolsets.sequencer.SequencerTools.copy_folders` | write | `folders` |
| `animation_toolset.toolsets.sequencer.SequencerTools.copy_sections` | write | `sections` |
| `animation_toolset.toolsets.sequencer.SequencerTools.copy_tracks` | write | `tracks` |
| `animation_toolset.toolsets.sequencer.SequencerTools.create_camera` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.create_level_sequence` | write | `package_path`, `asset_name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.delete_all_marked_frames` | write | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.delete_marked_frame` | write | `sequence`, `index` |
| `animation_toolset.toolsets.sequencer.SequencerTools.empty_selection` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.find_binding_by_name` | read | `sequence`, `name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.find_binding_by_tag` | read | `sequence`, `tag_name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.find_bindings_by_tag` | read | `sequence`, `tag_name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.find_marked_frame_by_label` | read | `sequence`, `label` |
| `animation_toolset.toolsets.sequencer.SequencerTools.find_tracks_by_type` | read | `binding`, `track_type` |
| `animation_toolset.toolsets.sequencer.SequencerTools.fix_actor_references` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.focus_parent_sequence` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.focus_sub_sequence` | write | `sub_section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.force_evaluate` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_all_binding_tags` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_binding_id` | read | `sequence`, `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_binding_name` | read | `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_binding_tags` | read | `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_bindings` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_bound_objects` | read | `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_child_possessables` | read | `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_clock_source` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_current_sequence` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_display_rate` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_evaluation_type` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_focused_sequence` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_folder_contents` | read | `folder` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_loop_mode` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_marked_frames` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_playback_range` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_playback_speed` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_playhead_frame` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_root_folders` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_blend_type` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_completion_mode` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_ease_in` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_ease_out` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_post_roll_frames` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_pre_roll_frames` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_properties` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_range` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_row_index` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_section_to_key` | read | `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_sections` | read | `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_selected_bindings` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_selected_folders` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_selected_sections` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_selected_tracks` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_selection_range` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_sequence_lock_state` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_sub_sequence_hierarchy` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_tick_resolution` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_track_display_name` | read | `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_track_filter_names` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_tracks_on_binding` | read | `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_tracks_on_sequence` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_view_range` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.get_work_range` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.has_section_end_frame` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.has_section_start_frame` | read | `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.is_camera_cut_locked` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.is_playback_range_locked` | read | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.is_playing` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.is_sequence_locked` | read | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.is_track_filter_active` | read | `name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.open_sequence` | write | `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.paste_bindings` | write | `paste_token`, `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.paste_folders` | write | `paste_token`, `sequence` |
| `animation_toolset.toolsets.sequencer.SequencerTools.paste_sections` | write | `paste_token`, `target_tracks` |
| `animation_toolset.toolsets.sequencer.SequencerTools.paste_tracks` | write | `paste_token`, `sequence`, `target_bindings` |
| `animation_toolset.toolsets.sequencer.SequencerTools.pause` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.play` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.play_to` | write | `frame` |
| `animation_toolset.toolsets.sequencer.SequencerTools.rebind_component` | write | `component_bindings`, `component_name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.refresh_sequence` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_actors_from_binding` | write | `actors`, `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_all_bindings` | write | `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_binding` | write | `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_binding_tag` | write | `sequence`, `tag_name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_invalid_bindings` | write | `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_root_folder` | write | `sequence`, `folder` |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_section` | write | `track`, `section` |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_track` | write | `binding`, `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.remove_track_from_sequence` | write | `sequence`, `track` |
| `animation_toolset.toolsets.sequencer.SequencerTools.replace_binding_with_actors` | write | `actors`, `binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.restore_pre_animated_state` | write | none |
| `animation_toolset.toolsets.sequencer.SequencerTools.select_bindings` | write | `bindings` |
| `animation_toolset.toolsets.sequencer.SequencerTools.select_folders` | write | `folders` |
| `animation_toolset.toolsets.sequencer.SequencerTools.select_sections` | write | `sections` |
| `animation_toolset.toolsets.sequencer.SequencerTools.select_tracks` | write | `tracks` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_binding_name` | write | `binding`, `name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_byte_track_enum` | write | `track`, `enum_class_path` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_camera_cut_binding` | write | `section`, `camera_binding` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_camera_lock` | write | `lock` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_clock_source` | write | `sequence`, `clock_source` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_display_rate` | write | `sequence`, `numerator` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_evaluation_type` | write | `sequence`, `eval_type` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_loop_mode` | write | `loop` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_playback_range` | write | `sequence`, `start_frame`, `end_frame` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_playback_range_locked` | write | `sequence`, `locked` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_playback_speed` | write | `speed` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_playhead_frame` | write | `frame` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_property_name_and_path` | write | `track`, `display_name`, `property_path` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_animation` | write | `section`, `anim_sequence_path` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_blend_type` | write | `section`, `blend_type` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_completion_mode` | write | `section`, `completion_mode` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_ease_in` | write | `section`, `duration` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_ease_out` | write | `section`, `duration` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_end_bounded` | write | `section`, `bounded` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_post_roll_frames` | write | `section`, `frames` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_pre_roll_frames` | write | `section`, `frames` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_range` | write | `section`, `start_frame`, `end_frame` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_row_index` | write | `section`, `row_index` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_section_start_bounded` | write | `section`, `bounded` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_selection_range` | write | `start_frame`, `end_frame` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_sequence_locked` | write | `lock` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_tick_resolution` | write | `sequence`, `numerator` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_track_display_name` | write | `track`, `name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_track_filter_active` | write | `name`, `active` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_view_range` | write | `sequence`, `start_seconds`, `end_seconds` |
| `animation_toolset.toolsets.sequencer.SequencerTools.set_work_range` | write | `sequence`, `start_seconds`, `end_seconds` |
| `animation_toolset.toolsets.sequencer.SequencerTools.tag_binding` | write | `binding`, `tag_name` |
| `animation_toolset.toolsets.sequencer.SequencerTools.untag_binding` | write | `binding`, `tag_name` |

### ConsoleToolset.LogsToolset

4 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `ConsoleToolset.LogsToolset.GetLogCategories` | read | none |
| `ConsoleToolset.LogsToolset.GetLogEntries` | read | none |
| `ConsoleToolset.LogsToolset.GetVerbosity` | read | `logCategory` |
| `ConsoleToolset.LogsToolset.SetVerbosity` | write | `logCategory`, `verbosity` |

### editor_toolset.toolsets.programmatic.ProgrammaticToolset

2 tools; category `scripting`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `editor_toolset.toolsets.programmatic.ProgrammaticToolset.execute_tool_script` | execute | `script` |
| `editor_toolset.toolsets.programmatic.ProgrammaticToolset.get_execution_environment` | read | none |

### editor_toolset.toolsets.python_scripting.PythonScriptingTools

5 tools; category `scripting`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `editor_toolset.toolsets.python_scripting.PythonScriptingTools.execute_python` | execute | `script` |
| `editor_toolset.toolsets.python_scripting.PythonScriptingTools.get_symbol` | read | `name` |
| `editor_toolset.toolsets.python_scripting.PythonScriptingTools.grep_stubs` | read | `pattern` |
| `editor_toolset.toolsets.python_scripting.PythonScriptingTools.read_me` | read | none |
| `editor_toolset.toolsets.python_scripting.PythonScriptingTools.search_symbols` | read | `pattern` |

### EditorToolset.ActorToolset

21 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.ActorToolset.AddComponent` | write | `owner`, `componentType`, `name` |
| `EditorToolset.ActorToolset.AddTag` | write | `actor`, `tag` |
| `EditorToolset.ActorToolset.Diff` | read | `oldActor`, `newActor` |
| `EditorToolset.ActorToolset.GetActorBounds` | read | `actor` |
| `EditorToolset.ActorToolset.GetActorTransform` | read | `actor` |
| `EditorToolset.ActorToolset.GetCanonicalActorState` | read | `actor` |
| `EditorToolset.ActorToolset.GetComponentActor` | read | `component` |
| `EditorToolset.ActorToolset.GetComponents` | read | `actor` |
| `EditorToolset.ActorToolset.GetComponentTransform` | read | `component` |
| `EditorToolset.ActorToolset.GetLabel` | read | `actor` |
| `EditorToolset.ActorToolset.GetParentComponent` | read | `component` |
| `EditorToolset.ActorToolset.GetRootComponent` | read | `actor` |
| `EditorToolset.ActorToolset.GetTags` | read | `actor` |
| `EditorToolset.ActorToolset.HasTag` | read | `actor`, `tag` |
| `EditorToolset.ActorToolset.LookAt` | write | `actor`, `target` |
| `EditorToolset.ActorToolset.RemoveComponent` | write | `component` |
| `EditorToolset.ActorToolset.RemoveTag` | write | `actor`, `tag` |
| `EditorToolset.ActorToolset.SetActorTransform` | write | `actor`, `xform` |
| `EditorToolset.ActorToolset.SetComponentTransform` | write | `component`, `xform` |
| `EditorToolset.ActorToolset.SetLabel` | write | `actor`, `label` |
| `EditorToolset.ActorToolset.SetParentComponent` | write | `component` |

### EditorToolset.AssetToolset

24 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.AssetToolset.AddUserAssetTags` | write | `assetPath`, `tags` |
| `EditorToolset.AssetToolset.CreateFolder` | write | `path` |
| `EditorToolset.AssetToolset.Delete` | write | `path` |
| `EditorToolset.AssetToolset.Duplicate` | write | `path`, `newPath` |
| `EditorToolset.AssetToolset.Exists` | read | `path` |
| `EditorToolset.AssetToolset.FindAssets` | read | none |
| `EditorToolset.AssetToolset.FixUpRedirectors` | write | `path` |
| `EditorToolset.AssetToolset.GetAssetClass` | read | `assetPath` |
| `EditorToolset.AssetToolset.GetAssetContentRoots` | read | none |
| `EditorToolset.AssetToolset.GetAssetTags` | read | `assetPath` |
| `EditorToolset.AssetToolset.GetDependencies` | read | `assetPath` |
| `EditorToolset.AssetToolset.GetMetadataTags` | read | `assetPath` |
| `EditorToolset.AssetToolset.GetReferencers` | read | `assetPath` |
| `EditorToolset.AssetToolset.GetUserAssetTags` | read | `assetPath` |
| `EditorToolset.AssetToolset.GetVirtualPaths` | read | `paths` |
| `EditorToolset.AssetToolset.IsDirty` | read | `assetPath` |
| `EditorToolset.AssetToolset.ListFolders` | read | `rootPath` |
| `EditorToolset.AssetToolset.LoadAsset` | read | `assetPath` |
| `EditorToolset.AssetToolset.Move` | write | `path`, `newPath` |
| `EditorToolset.AssetToolset.ReloadAsset` | write | `assetPath` |
| `EditorToolset.AssetToolset.RemoveUserAssetTags` | write | `assetPath`, `tags` |
| `EditorToolset.AssetToolset.SaveAsset` | write | `assetPath` |
| `EditorToolset.AssetToolset.UpdateMetadataTags` | write | `assetPath` |
| `EditorToolset.AssetToolset.ValidateAssets` | read | `assetPaths` |

### EditorToolset.CurveAtlasToolset

13 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.CurveAtlasToolset.AddGradient` | write | `atlas`, `gradient` |
| `EditorToolset.CurveAtlasToolset.CreateAtlas` | write | `folderPath`, `assetName` |
| `EditorToolset.CurveAtlasToolset.CreateGradient` | write | `folderPath`, `assetName` |
| `EditorToolset.CurveAtlasToolset.GetAlphaStops` | read | `gradient` |
| `EditorToolset.CurveAtlasToolset.GetChannelKeys` | read | `gradient`, `channel` |
| `EditorToolset.CurveAtlasToolset.GetColorStops` | read | `gradient` |
| `EditorToolset.CurveAtlasToolset.GetGradients` | read | `atlas` |
| `EditorToolset.CurveAtlasToolset.RemoveGradient` | write | `atlas`, `gradient` |
| `EditorToolset.CurveAtlasToolset.SampleGradient` | read | `gradient`, `time` |
| `EditorToolset.CurveAtlasToolset.SetAlphaStops` | write | `gradient`, `stops` |
| `EditorToolset.CurveAtlasToolset.SetChannelKeys` | write | `gradient`, `channel`, `keys` |
| `EditorToolset.CurveAtlasToolset.SetColorStops` | write | `gradient`, `stops` |
| `EditorToolset.CurveAtlasToolset.SetGradients` | write | `atlas`, `gradients` |

### EditorToolset.CurveTableToolset

10 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.CurveTableToolset.AddKey` | write | `curveTable`, `rowName`, `key` |
| `EditorToolset.CurveTableToolset.AddRow` | write | `curveTable`, `rowName` |
| `EditorToolset.CurveTableToolset.Create` | write | `folderPath`, `assetName` |
| `EditorToolset.CurveTableToolset.Diff` | read | `oldAssetPath`, `newAssetPath` |
| `EditorToolset.CurveTableToolset.GetKeys` | read | `curveTable`, `rowName` |
| `EditorToolset.CurveTableToolset.ImportFile` | write | `folderPath`, `assetName`, `sourceFile`, `interpMode` |
| `EditorToolset.CurveTableToolset.ListRows` | read | `curveTable` |
| `EditorToolset.CurveTableToolset.RemoveRow` | write | `curveTable`, `rowName` |
| `EditorToolset.CurveTableToolset.RenameRow` | write | `curveTable`, `rowName`, `newRowName` |
| `EditorToolset.CurveTableToolset.SetKeys` | write | `curveTable`, `rowName`, `keys` |

### EditorToolset.DataTableToolset

11 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.DataTableToolset.AddRows` | write | `dataTable`, `rowNames` |
| `EditorToolset.DataTableToolset.Create` | write | `folderPath`, `assetName`, `schema` |
| `EditorToolset.DataTableToolset.Diff` | read | `oldAssetPath`, `newAssetPath` |
| `EditorToolset.DataTableToolset.GetRows` | read | `dataTable`, `rowNames` |
| `EditorToolset.DataTableToolset.GetSchema` | read | `dataTable` |
| `EditorToolset.DataTableToolset.ImportFile` | write | `folderPath`, `assetName`, `sourceFile`, `schema` |
| `EditorToolset.DataTableToolset.ListRows` | read | `dataTable` |
| `EditorToolset.DataTableToolset.RemoveRows` | write | `dataTable`, `rowNames` |
| `EditorToolset.DataTableToolset.RenameRows` | write | `dataTable`, `renames` |
| `EditorToolset.DataTableToolset.SearchRowStructs` | read | none |
| `EditorToolset.DataTableToolset.SetRows` | write | `dataTable`, `values` |

### EditorToolset.EditorAppToolset

38 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.EditorAppToolset.AddAssetsToCollection` | write | `collection`, `assetPaths` |
| `EditorToolset.EditorAppToolset.CaptureAssetImage` | read | `assetPath` |
| `EditorToolset.EditorAppToolset.CaptureEditorImage` | read | none |
| `EditorToolset.EditorAppToolset.CaptureViewport` | read | none |
| `EditorToolset.EditorAppToolset.CreateCollection` | write | `collectionName`, `shareType` |
| `EditorToolset.EditorAppToolset.DestroyCollection` | write | `collection` |
| `EditorToolset.EditorAppToolset.FocusOnActors` | write | `actors` |
| `EditorToolset.EditorAppToolset.GetActiveEditorModes` | read | none |
| `EditorToolset.EditorAppToolset.GetAssetEditorSelection` | read | `asset` |
| `EditorToolset.EditorAppToolset.GetAssetThumbnails` | read | `assetPaths` |
| `EditorToolset.EditorAppToolset.GetCameraTransform` | read | none |
| `EditorToolset.EditorAppToolset.GetCollectionAssets` | read | `collection` |
| `EditorToolset.EditorAppToolset.GetContentBrowserPath` | read | none |
| `EditorToolset.EditorAppToolset.GetOpenAssets` | read | none |
| `EditorToolset.EditorAppToolset.GetPivotLocation` | read | none |
| `EditorToolset.EditorAppToolset.GetSelectedActors` | read | none |
| `EditorToolset.EditorAppToolset.GetSelectedAssets` | read | none |
| `EditorToolset.EditorAppToolset.GetSelectedOutlinerFolders` | read | none |
| `EditorToolset.EditorAppToolset.GetShowFlag` | read | `flagName` |
| `EditorToolset.EditorAppToolset.GetVisibleActors` | read | none |
| `EditorToolset.EditorAppToolset.ListCollections` | read | none |
| `EditorToolset.EditorAppToolset.ListEditorModes` | read | none |
| `EditorToolset.EditorAppToolset.ListShowFlags` | read | none |
| `EditorToolset.EditorAppToolset.OpenEditorForAsset` | write | `assetPath` |
| `EditorToolset.EditorAppToolset.RemoveAssetsFromCollection` | write | `collection`, `assetPaths` |
| `EditorToolset.EditorAppToolset.ScreenCoordsToWorld` | read | `coords` |
| `EditorToolset.EditorAppToolset.SelectActors` | write | `actors` |
| `EditorToolset.EditorAppToolset.SelectAssetEditorObjects` | write | `asset`, `objects` |
| `EditorToolset.EditorAppToolset.SelectAssets` | write | `assetPaths` |
| `EditorToolset.EditorAppToolset.SelectOutlinerFolders` | write | `folderPaths` |
| `EditorToolset.EditorAppToolset.SetCameraTransform` | write | `transform` |
| `EditorToolset.EditorAppToolset.SetContentBrowserPath` | write | `path` |
| `EditorToolset.EditorAppToolset.SetEditorMode` | write | `modeId` |
| `EditorToolset.EditorAppToolset.SetPivotLocation` | write | `location` |
| `EditorToolset.EditorAppToolset.SetShowFlag` | write | `flagName`, `bEnabled` |
| `EditorToolset.EditorAppToolset.SetViewportViewMode` | write | `viewMode` |
| `EditorToolset.EditorAppToolset.ShowNotification` | write | `message` |
| `EditorToolset.EditorAppToolset.WorldPosToScreenCoords` | read | `position` |

### EditorToolset.LevelToolset

28 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.LevelToolset.AddActorsToDataLayer` | write | `actors`, `assetPath` |
| `EditorToolset.LevelToolset.AddToSceneFromAsset` | write | `assetPath`, `name`, `xform` |
| `EditorToolset.LevelToolset.AddToSceneFromClass` | write | `actorType`, `name`, `xform` |
| `EditorToolset.LevelToolset.CreateDataLayerAsset` | write | `assetPath` |
| `EditorToolset.LevelToolset.CreateLevel` | write | `levelPath` |
| `EditorToolset.LevelToolset.DeleteFolder` | write | `folderPath` |
| `EditorToolset.LevelToolset.Diff` | read | `oldScenePath`, `newScenePath` |
| `EditorToolset.LevelToolset.FindActors` | read | none |
| `EditorToolset.LevelToolset.GetActorAssetPath` | read | `actor` |
| `EditorToolset.LevelToolset.GetActorsInDataLayer` | read | `assetPath` |
| `EditorToolset.LevelToolset.GetActorsInFolder` | read | `folderPath` |
| `EditorToolset.LevelToolset.GetCollisionChannels` | read | none |
| `EditorToolset.LevelToolset.GetCurrentLevel` | read | none |
| `EditorToolset.LevelToolset.GetDataLayers` | read | none |
| `EditorToolset.LevelToolset.GetFolders` | read | none |
| `EditorToolset.LevelToolset.IsActorHidden` | read | `actor` |
| `EditorToolset.LevelToolset.LoadActors` | write | `actors` |
| `EditorToolset.LevelToolset.LoadLevel` | write | `levelPath` |
| `EditorToolset.LevelToolset.RemoveActorsFromDataLayer` | write | `actors`, `assetPath` |
| `EditorToolset.LevelToolset.RemoveFromScene` | write | `actor` |
| `EditorToolset.LevelToolset.RenameFolder` | write | `oldPath`, `newPath` |
| `EditorToolset.LevelToolset.ReplaceActorsWithAsset` | write | `actors`, `assetPath` |
| `EditorToolset.LevelToolset.ReplaceActorsWithClass` | write | `actors`, `actorType` |
| `EditorToolset.LevelToolset.SaveActor` | write | `actor` |
| `EditorToolset.LevelToolset.SetActorFolder` | write | `actor`, `folderPath` |
| `EditorToolset.LevelToolset.SetActorHidden` | write | `actor`, `bHidden` |
| `EditorToolset.LevelToolset.TraceWorld` | read | `start`, `end` |
| `EditorToolset.LevelToolset.UnloadActors` | write | `actors` |

### EditorToolset.MaterialInstanceToolset

14 tools; category `materials`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.MaterialInstanceToolset.ClearParameters` | write | `instance` |
| `EditorToolset.MaterialInstanceToolset.Create` | write | `folderPath`, `assetName`, `parent` |
| `EditorToolset.MaterialInstanceToolset.Diff` | read | `oldAssetPath`, `newAssetPath` |
| `EditorToolset.MaterialInstanceToolset.GetScalarParameter` | read | `instance`, `name` |
| `EditorToolset.MaterialInstanceToolset.GetStaticSwitchParameter` | read | `instance`, `name` |
| `EditorToolset.MaterialInstanceToolset.GetTextureParameter` | read | `instance`, `name` |
| `EditorToolset.MaterialInstanceToolset.GetVectorParameter` | read | `instance`, `name` |
| `EditorToolset.MaterialInstanceToolset.ListParameters` | read | `material` |
| `EditorToolset.MaterialInstanceToolset.SetParameterOverride` | write | `instance`, `name`, `bOverride` |
| `EditorToolset.MaterialInstanceToolset.SetParent` | write | `instance`, `parent` |
| `EditorToolset.MaterialInstanceToolset.SetScalarParameter` | write | `instance`, `name`, `value` |
| `EditorToolset.MaterialInstanceToolset.SetStaticSwitchParameter` | write | `instance`, `name`, `value` |
| `EditorToolset.MaterialInstanceToolset.SetTextureParameter` | write | `instance`, `name`, `value` |
| `EditorToolset.MaterialInstanceToolset.SetVectorParameter` | write | `instance`, `name`, `value` |

### EditorToolset.MaterialToolset

25 tools; category `materials`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.MaterialToolset.AddExpression` | write | `materialOrFunction`, `expressionClass` |
| `EditorToolset.MaterialToolset.ConnectExpressions` | write | `fromExpression`, `fromOutputName`, `toExpression`, `toInputName` |
| `EditorToolset.MaterialToolset.ConnectToOutput` | write | `expression`, `outputName`, `materialProperty` |
| `EditorToolset.MaterialToolset.CreateFunction` | write | `folderPath`, `assetName` |
| `EditorToolset.MaterialToolset.CreateMaterial` | write | `folderPath`, `assetName` |
| `EditorToolset.MaterialToolset.CreateParameterCollection` | write | `folderPath`, `assetName` |
| `EditorToolset.MaterialToolset.DeleteExpression` | write | `materialOrFunction`, `expression` |
| `EditorToolset.MaterialToolset.DeleteParameterGroup` | write | `materialOrFunction`, `groupName` |
| `EditorToolset.MaterialToolset.DeleteUnusedExpressions` | write | `material` |
| `EditorToolset.MaterialToolset.DiffFunction` | read | `oldAssetPath`, `newAssetPath` |
| `EditorToolset.MaterialToolset.DiffMaterial` | read | `oldAssetPath`, `newAssetPath` |
| `EditorToolset.MaterialToolset.DisconnectExpressions` | write | `toExpression`, `toInputName` |
| `EditorToolset.MaterialToolset.DisconnectFromOutput` | write | `material`, `materialProperty` |
| `EditorToolset.MaterialToolset.GetExpressionInputNames` | read | `expression` |
| `EditorToolset.MaterialToolset.GetExpressionInputs` | read | `materialOrFunction`, `expression` |
| `EditorToolset.MaterialToolset.GetExpressionOutputNames` | read | `expression` |
| `EditorToolset.MaterialToolset.GetExpressions` | read | `materialOrFunction` |
| `EditorToolset.MaterialToolset.GetPropertyInput` | read | `material`, `materialProperty` |
| `EditorToolset.MaterialToolset.GetReferencingMaterials` | read | `materialFunction` |
| `EditorToolset.MaterialToolset.GetStatistics` | read | `material` |
| `EditorToolset.MaterialToolset.LayoutExpressions` | write | `materialOrFunction` |
| `EditorToolset.MaterialToolset.ListExpressionClasses` | read | `materialOrFunction` |
| `EditorToolset.MaterialToolset.ListParameterGroups` | read | `materialOrFunction` |
| `EditorToolset.MaterialToolset.Recompile` | write | `materialOrFunction` |
| `EditorToolset.MaterialToolset.RenameParameterGroup` | write | `materialOrFunction`, `oldName`, `newName` |

### EditorToolset.ObjectToolset

6 tools; category `objects`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.ObjectToolset.GetClass` | read | `instance` |
| `EditorToolset.ObjectToolset.GetProperties` | read | `instance`, `properties` |
| `EditorToolset.ObjectToolset.ListProperties` | read | `instance` |
| `EditorToolset.ObjectToolset.ResetProperties` | write | `instance`, `properties` |
| `EditorToolset.ObjectToolset.SearchSubclasses` | read | `baseClass` |
| `EditorToolset.ObjectToolset.SetProperties` | write | `instance`, `values` |

### EditorToolset.PrimitiveToolset

4 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.PrimitiveToolset.AddCone` | write | `actor`, `name` |
| `EditorToolset.PrimitiveToolset.AddCube` | write | `actor`, `name` |
| `EditorToolset.PrimitiveToolset.AddCylinder` | write | `actor`, `name` |
| `EditorToolset.PrimitiveToolset.AddSphere` | write | `actor`, `name` |

### EditorToolset.SkeletalMeshToolset

22 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.SkeletalMeshToolset.AddSocket` | write | `mesh`, `socketName`, `boneName` |
| `EditorToolset.SkeletalMeshToolset.AssignPhysicsAsset` | write | `mesh`, `physicsAsset` |
| `EditorToolset.SkeletalMeshToolset.GetBoneChildren` | read | `mesh`, `boneName` |
| `EditorToolset.SkeletalMeshToolset.GetBoneNames` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetBoneParent` | read | `mesh`, `boneName` |
| `EditorToolset.SkeletalMeshToolset.GetBounds` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetLodCount` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetMaterial` | read | `mesh`, `slotName` |
| `EditorToolset.SkeletalMeshToolset.GetMaterialSlots` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetMorphTargetNames` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetPhysicsAsset` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetSectionCount` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetSkeleton` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetSocketBone` | read | `mesh`, `socketName` |
| `EditorToolset.SkeletalMeshToolset.GetSocketNames` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.GetSocketTransform` | read | `mesh`, `socketName` |
| `EditorToolset.SkeletalMeshToolset.GetVertexCount` | read | `mesh` |
| `EditorToolset.SkeletalMeshToolset.ImportFile` | write | `folderPath`, `assetName`, `sourceFile` |
| `EditorToolset.SkeletalMeshToolset.RemoveSocket` | write | `mesh`, `socketName` |
| `EditorToolset.SkeletalMeshToolset.RenameSocket` | write | `mesh`, `oldName`, `newName` |
| `EditorToolset.SkeletalMeshToolset.SetMaterial` | write | `mesh`, `slotName`, `material` |
| `EditorToolset.SkeletalMeshToolset.SetSocketTransform` | write | `mesh`, `socketName`, `transform` |

### EditorToolset.SoundWaveToolset

1 tools; category `audio`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.SoundWaveToolset.ImportFile` | write | `folderPath`, `assetName`, `sourceFile` |

### EditorToolset.StaticMeshToolset

22 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.StaticMeshToolset.GenerateConvexCollisions` | write | `mesh` |
| `EditorToolset.StaticMeshToolset.GenerateLods` | write | `mesh`, `trianglePercents` |
| `EditorToolset.StaticMeshToolset.GetBounds` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.GetCollisionComplexity` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.GetLodCount` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.GetLodThresholds` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.GetMaterial` | read | `mesh`, `slotName` |
| `EditorToolset.StaticMeshToolset.GetMaterialSlots` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.GetQualityLevelMinLod` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.GetQualityLevelMinLodDefault` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.GetTriangleCount` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.GetVertexCount` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.ImportFile` | write | `folderPath`, `assetName`, `sourceFile` |
| `EditorToolset.StaticMeshToolset.IsNaniteMesh` | read | `mesh` |
| `EditorToolset.StaticMeshToolset.RemoveCollisions` | write | `mesh` |
| `EditorToolset.StaticMeshToolset.RemoveLods` | write | `mesh` |
| `EditorToolset.StaticMeshToolset.SetCollisionComplexity` | write | `mesh`, `complexity` |
| `EditorToolset.StaticMeshToolset.SetLodThresholds` | write | `mesh`, `thresholds` |
| `EditorToolset.StaticMeshToolset.SetMaterial` | write | `mesh`, `slotName`, `material` |
| `EditorToolset.StaticMeshToolset.SetNaniteEnabled` | write | `mesh`, `bEnabled` |
| `EditorToolset.StaticMeshToolset.SetQualityLevelMinLod` | write | `mesh`, `overrides` |
| `EditorToolset.StaticMeshToolset.SetQualityLevelMinLodDefault` | write | `mesh`, `default` |

### EditorToolset.TextureToolset

4 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `EditorToolset.TextureToolset.ExportPng` | write | `texture`, `filePath` |
| `EditorToolset.TextureToolset.GetSize` | read | `texture` |
| `EditorToolset.TextureToolset.ImportFile` | write | `folderPath`, `assetName`, `sourceFile` |
| `EditorToolset.TextureToolset.ReadTexture` | read | `texture` |

### FortGameplayToolset.FortPlayerToolset

1 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `FortGameplayToolset.FortPlayerToolset.GetLocalPlayerState` | read | none |

### GameplayTagsToolset.GameplayTagsToolset

4 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `GameplayTagsToolset.GameplayTagsToolset.FindReferencersByTag` | read | `tagName` |
| `GameplayTagsToolset.GameplayTagsToolset.GetTagInfo` | read | `tagName` |
| `GameplayTagsToolset.GameplayTagsToolset.ListTags` | read | `parentTag` |
| `GameplayTagsToolset.GameplayTagsToolset.ListTagsInSource` | read | `tagSource` |

### geometry_toolset.geometry_ops.GeometryTools

6 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `geometry_toolset.geometry_ops.GeometryTools.append_box` | write | `component`, `transform`, `dimensions` |
| `geometry_toolset.geometry_ops.GeometryTools.append_cone` | write | `component`, `transform`, `base_radius`, `top_radius`, `height` |
| `geometry_toolset.geometry_ops.GeometryTools.append_cylinder` | write | `component`, `transform`, `radius`, `height` |
| `geometry_toolset.geometry_ops.GeometryTools.append_disc` | write | `component`, `transform`, `radius` |
| `geometry_toolset.geometry_ops.GeometryTools.append_sphere` | write | `component`, `transform`, `radius` |
| `geometry_toolset.geometry_ops.GeometryTools.append_torus` | write | `component`, `transform`, `major_radius`, `minor_radius` |

### InsightsToolset.InsightsTargetToolset

3 tools; category `profiling`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `InsightsToolset.InsightsTargetToolset.ListCaptures` | read | none |
| `InsightsToolset.InsightsTargetToolset.ListSavedCaptures` | read | none |
| `InsightsToolset.InsightsTargetToolset.ListTargets` | execute | none |

### InsightsToolset.MemorySnapshotToolset

2 tools; category `profiling`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `InsightsToolset.MemorySnapshotToolset.CanSnapshot` | read | `instanceId` |
| `InsightsToolset.MemorySnapshotToolset.TakeSnapshot` | execute | `instanceId` |

### InsightsToolset.TimingProfilerToolset

5 tools; category `profiling`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `InsightsToolset.TimingProfilerToolset.CanCapture` | read | `instanceId` |
| `InsightsToolset.TimingProfilerToolset.GetCaptureStatus` | read | `instanceId` |
| `InsightsToolset.TimingProfilerToolset.GetRecordedChannels` | read | `kind` |
| `InsightsToolset.TimingProfilerToolset.StartCapture` | execute | `instanceId` |
| `InsightsToolset.TimingProfilerToolset.StopCapture` | execute | `instanceId` |

### MetaSoundToolset.MetaSoundAuthoringToolset

8 tools; category `audio`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `MetaSoundToolset.MetaSoundAuthoringToolset.AttachBuilderToAsset` | write | `assetPath`, `builderName`, `page` |
| `MetaSoundToolset.MetaSoundAuthoringToolset.BuildToAsset` | write | `builderName`, `assetName`, `packagePath`, `author` |
| `MetaSoundToolset.MetaSoundAuthoringToolset.CommitBuilderToAsset` | write | `builderName` |
| `MetaSoundToolset.MetaSoundAuthoringToolset.CreatePatchPresetBuilder` | write | `presetName`, `referencedPatchPath` |
| `MetaSoundToolset.MetaSoundAuthoringToolset.CreateSourcePresetBuilder` | write | `presetName`, `referencedSourcePath` |
| `MetaSoundToolset.MetaSoundAuthoringToolset.DetachBuilderFromAsset` | write | `builderName` |
| `MetaSoundToolset.MetaSoundAuthoringToolset.FindMetaSoundAssets` | read | `pattern` |
| `MetaSoundToolset.MetaSoundAuthoringToolset.SetDefaults` | write | `builderName`, `defaults` |

### MVVMToolset.MVVMToolset

27 tools; category `ui`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `MVVMToolset.MVVMToolset.AddViewCondition` | write | `widgetBlueprint`, `sourceContext`, `sourcePropertyPath`, `destinationContext`, `destinationPropertyPath`, `operation`, `value` |
| `MVVMToolset.MVVMToolset.AddViewModelProperty` | write | `viewModel`, `propertyName`, `propertyType`, `defaultValue` |
| `MVVMToolset.MVVMToolset.AddViewModelToWidget` | write | `widgetBlueprint`, `viewModelClass` |
| `MVVMToolset.MVVMToolset.ClearConversionFunctionArgumentPath` | write | `widgetBlueprint`, `bindingId`, `argumentName` |
| `MVVMToolset.MVVMToolset.CreateViewBinding` | write | `widgetBlueprint`, `sourceContext`, `sourcePropertyPath`, `destinationContext`, `destinationPropertyPath`, `conversionName` |
| `MVVMToolset.MVVMToolset.CreateViewEventBinding` | execute | `widgetBlueprint`, `eventContext`, `eventPropertyPath`, `destinationContext`, `destinationPropertyPath` |
| `MVVMToolset.MVVMToolset.FixupMVVMData` | execute | `widgetBlueprint` |
| `MVVMToolset.MVVMToolset.GetWidgetViewConfig` | read | `widgetBlueprint` |
| `MVVMToolset.MVVMToolset.ListBindableWidgetProperties` | read | `widgetBlueprint`, `widget` |
| `MVVMToolset.MVVMToolset.ListBindingConversionOptions` | read | `widgetBlueprint`, `sourceContext`, `sourcePropertyPath`, `destinationContext`, `destinationPropertyPath` |
| `MVVMToolset.MVVMToolset.ListClassBindableFields` | read | `targetClass`, `accessorClass` |
| `MVVMToolset.MVVMToolset.ListConversionFunctions` | read | `widgetBlueprint` |
| `MVVMToolset.MVVMToolset.ListPropertyPathBindableFields` | read | `widgetBlueprint`, `context`, `propertyPath` |
| `MVVMToolset.MVVMToolset.ListViewConditions` | read | `widgetBlueprint` |
| `MVVMToolset.MVVMToolset.ListViewModels` | read | `searchPath` |
| `MVVMToolset.MVVMToolset.ListWidgetViewBindings` | read | `widgetBlueprint` |
| `MVVMToolset.MVVMToolset.ListWidgetViewEventBindings` | read | `widgetBlueprint` |
| `MVVMToolset.MVVMToolset.ListWidgetViewEvents` | execute | `widgetBlueprint` |
| `MVVMToolset.MVVMToolset.ListWidgetViewModels` | read | `widgetBlueprint` |
| `MVVMToolset.MVVMToolset.RemoveViewCondition` | write | `widgetBlueprint`, `condition` |
| `MVVMToolset.MVVMToolset.RemoveWidgetViewBinding` | write | `widgetBlueprint`, `bindingId` |
| `MVVMToolset.MVVMToolset.SetBindingMode` | write | `widgetBlueprint`, `bindingId`, `mode` |
| `MVVMToolset.MVVMToolset.SetConversionFunctionArgumentLiteral` | write | `widgetBlueprint`, `bindingId`, `argumentName`, `value` |
| `MVVMToolset.MVVMToolset.SetEventBindingArgumentLiteral` | write | `widgetBlueprint`, `event`, `argumentName`, `value` |
| `MVVMToolset.MVVMToolset.SetViewConditionOperation` | write | `widgetBlueprint`, `condition`, `operation`, `value` |
| `MVVMToolset.MVVMToolset.SetWidgetViewBindingEnabled` | write | `widgetBlueprint`, `bindingId` |
| `MVVMToolset.MVVMToolset.SetWidgetViewConfig` | write | `widgetBlueprint`, `configuration` |

### NiagaraToolsets.NiagaraToolset_Assets

3 tools; category `niagara`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `NiagaraToolsets.NiagaraToolset_Assets.FindNiagaraScripts` | read | `folderPath`, `name`, `usages`, `visibilities`, `supportedUsages`, `bRecursive`, `bIncludeDeprecated` |
| `NiagaraToolsets.NiagaraToolset_Assets.GetAssetDiscoveryInfo` | read | none |
| `NiagaraToolsets.NiagaraToolset_Assets.GetNiagaraScriptDigest` | read | `objectPath` |

### NiagaraToolsets.NiagaraToolset_Component

4 tools; category `niagara`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `NiagaraToolsets.NiagaraToolset_Component.GetUserVariables` | read | `component` |
| `NiagaraToolsets.NiagaraToolset_Component.GetVariable` | read | `component`, `var` |
| `NiagaraToolsets.NiagaraToolset_Component.SetSystem` | write | `niagaraComponent`, `system`, `bResetExistingOverrideParameters` |
| `NiagaraToolsets.NiagaraToolset_Component.SetVariable` | write | `component`, `variable` |

### NiagaraToolsets.NiagaraToolset_Info

1 tools; category `niagara`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `NiagaraToolsets.NiagaraToolset_Info.UEnum_Info` | read | `enum` |

### NiagaraToolsets.NiagaraToolset_System

46 tools; category `niagara`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `NiagaraToolsets.NiagaraToolset_System.AddEmitter` | write | `system`, `templateEmitter`, `emitterName` |
| `NiagaraToolsets.NiagaraToolset_System.AddModule` | write | `moduleLocationRef`, `moduleAsset` |
| `NiagaraToolsets.NiagaraToolset_System.AddRenderer` | write | `newRendererLocation`, `rendererClass` |
| `NiagaraToolsets.NiagaraToolset_System.AddSetParameterEntry` | write | `moduleRef`, `entry` |
| `NiagaraToolsets.NiagaraToolset_System.AddSetParametersModule` | write | `moduleLocationRef`, `parameters` |
| `NiagaraToolsets.NiagaraToolset_System.AddUserVariables` | write | `system`, `variablesToAdd` |
| `NiagaraToolsets.NiagaraToolset_System.ApplyStackIssueFix` | write | `system`, `issueId`, `fixId` |
| `NiagaraToolsets.NiagaraToolset_System.CreateNiagaraSystem` | write | `assetName`, `assetPath`, `templateSystem` |
| `NiagaraToolsets.NiagaraToolset_System.GetAvailableDynamicInputs` | read | `type` |
| `NiagaraToolsets.NiagaraToolset_System.GetDataInterfaceSchema` | read | `dataInterfaceClass` |
| `NiagaraToolsets.NiagaraToolset_System.GetDynamicInputChain` | read | `stackInputRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetDynamicInputSchema` | read | `dynamicInputReference` |
| `NiagaraToolsets.NiagaraToolset_System.GetDynamicInputSchemaFromAsset` | read | `dynamicInputAsset` |
| `NiagaraToolsets.NiagaraToolset_System.GetEmitterData` | read | `emitterRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetEmitterInputValues` | read | `emitterRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetEmitterSchema` | read | none |
| `NiagaraToolsets.NiagaraToolset_System.GetEmitterSummary` | read | `emitterRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetEmitterTopology` | read | `emitterRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetModuleInputValues` | read | `moduleRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetModuleSchema` | read | `moduleReference` |
| `NiagaraToolsets.NiagaraToolset_System.GetModuleSchemaFromAsset` | read | `moduleAsset` |
| `NiagaraToolsets.NiagaraToolset_System.GetModuleTopology` | read | `moduleRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetRendererData` | read | `rendererRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetRendererSchema` | read | `rendererClass` |
| `NiagaraToolsets.NiagaraToolset_System.GetScriptStackInputValues` | read | `scriptRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetScriptStackTopology` | read | `scriptRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetStackInputData` | read | `stackInputRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetStackInputSchema` | read | `inputReference` |
| `NiagaraToolsets.NiagaraToolset_System.GetStackInputTopology` | read | `stackInputRef` |
| `NiagaraToolsets.NiagaraToolset_System.GetStackIssues` | read | `system` |
| `NiagaraToolsets.NiagaraToolset_System.GetSystemCompileState` | read | `system` |
| `NiagaraToolsets.NiagaraToolset_System.GetSystemData` | read | `system` |
| `NiagaraToolsets.NiagaraToolset_System.GetSystemDependencies` | read | `system` |
| `NiagaraToolsets.NiagaraToolset_System.GetSystemSchema` | read | none |
| `NiagaraToolsets.NiagaraToolset_System.GetSystemSummary` | read | `system` |
| `NiagaraToolsets.NiagaraToolset_System.GetUserVariables` | read | `system` |
| `NiagaraToolsets.NiagaraToolset_System.RemoveEmitter` | write | `emitterToRemove` |
| `NiagaraToolsets.NiagaraToolset_System.RemoveModule` | write | `moduleToRemove` |
| `NiagaraToolsets.NiagaraToolset_System.RemoveRenderer` | write | `rendererToRemove` |
| `NiagaraToolsets.NiagaraToolset_System.RemoveSetParameterEntry` | write | `moduleRef`, `parameterName` |
| `NiagaraToolsets.NiagaraToolset_System.RemoveUserVariables` | write | `system`, `variablesToRemove` |
| `NiagaraToolsets.NiagaraToolset_System.SetEmitterData` | write | `emitter`, `emitterData` |
| `NiagaraToolsets.NiagaraToolset_System.SetModuleEnabled` | write | `moduleRef`, `bEnabled` |
| `NiagaraToolsets.NiagaraToolset_System.SetRendererData` | write | `renderer`, `rendererData` |
| `NiagaraToolsets.NiagaraToolset_System.SetStackInputData` | write | `stackInputRef`, `inputData` |
| `NiagaraToolsets.NiagaraToolset_System.SetSystemData` | write | `system`, `systemData` |

### PCGToolset.PCGSpatialToolset

1 tools; category `pcg`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `PCGToolset.PCGSpatialToolset.RunPCGInstantGraph` | execute | `graph`, `params` |

### PCGToolset.PCGToolset

30 tools; category `pcg`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `PCGToolset.PCGToolset.AddCommentBox` | write | `graph`, `nodes` |
| `PCGToolset.PCGToolset.AddNode` | write | `graph`, `nativeNodeType`, `nodeName` |
| `PCGToolset.PCGToolset.AddSubgraphNode` | write | `graph`, `subGraphForNode`, `nodeName` |
| `PCGToolset.PCGToolset.ConnectNodePins` | write | `fromNode`, `fromPinLabel`, `toNode`, `toPinLabel` |
| `PCGToolset.PCGToolset.CreateGraph` | write | `name` |
| `PCGToolset.PCGToolset.DisconnectNodePins` | write | `fromNode`, `fromPinLabel`, `toNode`, `toPinLabel` |
| `PCGToolset.PCGToolset.DrawSpline` | write | `actorLabel`, `actorTag`, `bRedraw`, `bClosedSpline` |
| `PCGToolset.PCGToolset.ExecuteGraphInstance` | execute | `pCGVolume` |
| `PCGToolset.PCGToolset.GetGraphDescription` | read | `graph` |
| `PCGToolset.PCGToolset.GetGraphInstanceParams` | read | `pCGVolume` |
| `PCGToolset.PCGToolset.GetGraphSchema` | read | `graph` |
| `PCGToolset.PCGToolset.GetGraphStructure` | read | `graph` |
| `PCGToolset.PCGToolset.GetNativeNodeSchema` | read | `nodeName` |
| `PCGToolset.PCGToolset.GetNodeDataView` | read | `pCGVolume`, `node` |
| `PCGToolset.PCGToolset.GetNodeInfo` | read | `node` |
| `PCGToolset.PCGToolset.ListAvailableSubgraphs` | read | none |
| `PCGToolset.PCGToolset.ListGraphInstances` | read | none |
| `PCGToolset.PCGToolset.ListNativeNodes` | read | none |
| `PCGToolset.PCGToolset.RemoveCommentBox` | write | `graph`, `commentId` |
| `PCGToolset.PCGToolset.RemoveGraphParams` | write | `graph`, `paramNames` |
| `PCGToolset.PCGToolset.RemoveNode` | write | `graph`, `node` |
| `PCGToolset.PCGToolset.RepositionNode` | write | `node`, `xPositionIdx`, `yPositionIdx` |
| `PCGToolset.PCGToolset.ResetGraphInstanceParams` | write | `pCGVolume`, `paramNames` |
| `PCGToolset.PCGToolset.SetGraphDescription` | write | `graph`, `description` |
| `PCGToolset.PCGToolset.SetGraphInstanceParams` | write | `pCGVolume`, `jsonParams` |
| `PCGToolset.PCGToolset.SetGraphParams` | write | `graph`, `params` |
| `PCGToolset.PCGToolset.SetNodeComment` | write | `node`, `nodeComment` |
| `PCGToolset.PCGToolset.SpawnGraphInstance` | write | `graph`, `name`, `transform` |
| `PCGToolset.PCGToolset.UpdateCommentBox` | write | `graph`, `commentId`, `nodes` |
| `PCGToolset.PCGToolset.UpdateNode` | write | `node` |

### PhysicsToolsets.PhysicsAssetToolset

17 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `PhysicsToolsets.PhysicsAssetToolset.AddBody` | write | `physicsAsset`, `boneName` |
| `PhysicsToolsets.PhysicsAssetToolset.AddConstraint` | write | `physicsAsset`, `bone1Name`, `bone2Name` |
| `PhysicsToolsets.PhysicsAssetToolset.CreateFromMesh` | write | `meshPath`, `bAssignToMesh` |
| `PhysicsToolsets.PhysicsAssetToolset.GetBodyMassScale` | read | `physicsAsset`, `boneName` |
| `PhysicsToolsets.PhysicsAssetToolset.GetBodyNames` | read | `physicsAsset` |
| `PhysicsToolsets.PhysicsAssetToolset.GetBodyPhysicsMode` | read | `physicsAsset`, `boneName` |
| `PhysicsToolsets.PhysicsAssetToolset.GetBodyShapes` | read | `physicsAsset`, `boneName` |
| `PhysicsToolsets.PhysicsAssetToolset.GetConstraints` | read | `physicsAsset` |
| `PhysicsToolsets.PhysicsAssetToolset.RemoveBody` | write | `physicsAsset`, `boneName` |
| `PhysicsToolsets.PhysicsAssetToolset.RemoveConstraint` | write | `physicsAsset`, `bone1Name`, `bone2Name` |
| `PhysicsToolsets.PhysicsAssetToolset.RemoveShape` | write | `physicsAsset`, `boneName`, `shapeName` |
| `PhysicsToolsets.PhysicsAssetToolset.SetBodyMassScale` | write | `physicsAsset`, `boneName`, `massScale` |
| `PhysicsToolsets.PhysicsAssetToolset.SetBodyPhysicsMode` | write | `physicsAsset`, `boneName`, `mode` |
| `PhysicsToolsets.PhysicsAssetToolset.SetBox` | write | `physicsAsset`, `boneName`, `shapeName`, `center`, `rotation`, `extentX`, `extentY`, `extentZ` |
| `PhysicsToolsets.PhysicsAssetToolset.SetCapsule` | write | `physicsAsset`, `boneName`, `shapeName`, `center`, `rotation`, `radius`, `length` |
| `PhysicsToolsets.PhysicsAssetToolset.SetConstraintLimits` | write | `physicsAsset`, `info` |
| `PhysicsToolsets.PhysicsAssetToolset.SetSphere` | write | `physicsAsset`, `boneName`, `shapeName`, `center`, `radius` |

### SceneCaptureToolset.SceneCaptureToolset

8 tools; category `scene-capture`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `SceneCaptureToolset.SceneCaptureToolset.Capture` | read | `world`, `camera`, `mode`, `options` |
| `SceneCaptureToolset.SceneCaptureToolset.CaptureActiveEditorView` | read | `mode`, `options` |
| `SceneCaptureToolset.SceneCaptureToolset.CaptureGameViewport` | read | `world` |
| `SceneCaptureToolset.SceneCaptureToolset.DescribeMode` | read | `mode` |
| `SceneCaptureToolset.SceneCaptureToolset.GetActiveEditorView` | read | none |
| `SceneCaptureToolset.SceneCaptureToolset.ListModes` | read | none |
| `SceneCaptureToolset.SceneCaptureToolset.ListViews` | read | `world` |
| `SceneCaptureToolset.SceneCaptureToolset.ListWorlds` | read | none |

### SpatialProfilerToolset.ProfilerToolset

15 tools; category `profiling`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `SpatialProfilerToolset.ProfilerToolset.AcquireSource` | execute | `instanceId` |
| `SpatialProfilerToolset.ProfilerToolset.ClearSamples` | execute | `bDiscardData` |
| `SpatialProfilerToolset.ProfilerToolset.GetMetricHotspots` | read | `source`, `metric`, `maxResults` |
| `SpatialProfilerToolset.ProfilerToolset.GetMetricStats` | read | `source`, `metric` |
| `SpatialProfilerToolset.ProfilerToolset.GetMonitorPerformanceEnabled` | read | none |
| `SpatialProfilerToolset.ProfilerToolset.GetSamplingStatus` | read | none |
| `SpatialProfilerToolset.ProfilerToolset.ListClients` | execute | none |
| `SpatialProfilerToolset.ProfilerToolset.ListMetrics` | read | `source` |
| `SpatialProfilerToolset.ProfilerToolset.ListSources` | read | none |
| `SpatialProfilerToolset.ProfilerToolset.OpenProfiler` | execute | none |
| `SpatialProfilerToolset.ProfilerToolset.ReleaseSource` | execute | `instanceId`, `bDiscardData` |
| `SpatialProfilerToolset.ProfilerToolset.RevealMetric` | execute | `source`, `metric` |
| `SpatialProfilerToolset.ProfilerToolset.SetEnabledMetrics` | write | `source`, `metricIds` |
| `SpatialProfilerToolset.ProfilerToolset.StartSampling` | execute | none |
| `SpatialProfilerToolset.ProfilerToolset.StopSampling` | execute | none |

### ToolsetRegistry.AgentSkillToolset

4 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `ToolsetRegistry.AgentSkillToolset.CreateSkill` | write | `folderPath`, `assetName`, `description`, `details` |
| `ToolsetRegistry.AgentSkillToolset.GetSkills` | read | `skillPaths` |
| `ToolsetRegistry.AgentSkillToolset.ListSkills` | read | none |
| `ToolsetRegistry.AgentSkillToolset.UpdateSkill` | write | `skillPath`, `description`, `details` |

### UMGToolSet.UMGDebugToolSet

6 tools; category `ui`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `UMGToolSet.UMGDebugToolSet.ClearWidgetLifetimeLog` | write | none |
| `UMGToolSet.UMGDebugToolSet.GetWidgetLifetimeEvents` | read | none |
| `UMGToolSet.UMGDebugToolSet.GetWidgetLifetimeLogStatus` | read | none |
| `UMGToolSet.UMGDebugToolSet.ShowWidgetLifetimeLogWindow` | write | none |
| `UMGToolSet.UMGDebugToolSet.StartWidgetLifetimeLogging` | write | none |
| `UMGToolSet.UMGDebugToolSet.StopWidgetLifetimeLogging` | write | none |

### UMGToolSet.UMGToolSet

20 tools; category `ui`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `UMGToolSet.UMGToolSet.AddUIComponent` | write | `widgetBlueprint`, `widgetName`, `componentClass` |
| `UMGToolSet.UMGToolSet.AddWidget` | write | `widgetBlueprint`, `widgetClass`, `widgetDisplayName` |
| `UMGToolSet.UMGToolSet.CompileWidgetBlueprint` | write | `widgetBlueprint` |
| `UMGToolSet.UMGToolSet.CreateWidgetBlueprint` | write | `folderPath`, `assetName`, `parentClass` |
| `UMGToolSet.UMGToolSet.GetContainerWidgetNavigationDoc` | read | `widgetClass` |
| `UMGToolSet.UMGToolSet.GetNamedSlots` | read | `widgetBlueprint` |
| `UMGToolSet.UMGToolSet.GetWidgetClassInfo` | read | `widgetClass` |
| `UMGToolSet.UMGToolSet.GetWidgets` | read | `widgetBlueprint` |
| `UMGToolSet.UMGToolSet.ListWidgetBlueprints` | read | `folderPath` |
| `UMGToolSet.UMGToolSet.ListWidgetClasses` | read | none |
| `UMGToolSet.UMGToolSet.MoveUIComponent` | write | `widgetBlueprint`, `widgetName`, `componentClassToMove`, `relativeToComponentClass`, `bMoveAfter` |
| `UMGToolSet.UMGToolSet.MoveWidget` | write | `widgetBlueprint`, `widget`, `newParent` |
| `UMGToolSet.UMGToolSet.RemoveUIComponent` | write | `widgetBlueprint`, `widgetName`, `componentClass` |
| `UMGToolSet.UMGToolSet.RemoveWidget` | write | `widgetBlueprint`, `widget` |
| `UMGToolSet.UMGToolSet.RenameWidget` | write | `widgetBlueprint`, `widget`, `newDisplayName` |
| `UMGToolSet.UMGToolSet.ReplaceWidgetWithChild` | write | `widgetBlueprint`, `widgetToReplace` |
| `UMGToolSet.UMGToolSet.ReplaceWidgetWithNamedSlot` | write | `widgetBlueprint`, `widgetToReplace`, `namedSlot` |
| `UMGToolSet.UMGToolSet.ReplaceWidgetWithTemplate` | write | `widgetBlueprint`, `widgetToReplace`, `templateClass` |
| `UMGToolSet.UMGToolSet.SetNamedSlotContent` | write | `widgetBlueprint`, `slotName`, `widgetClass`, `widgetName` |
| `UMGToolSet.UMGToolSet.WrapWidgets` | write | `widgetBlueprint`, `widgets`, `wrapperClass` |

### ValkyrieFortniteToolset.BeaconClientsToolset

1 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `ValkyrieFortniteToolset.BeaconClientsToolset.ListClients` | read | none |

### ValkyrieFortniteToolset.DeviceToolset

12 tools; category `devices`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `ValkyrieFortniteToolset.DeviceToolset.AddEventBinding` | execute | `sourceDevicePath`, `sourceEvent`, `targetDevicePath`, `targetFunction` |
| `ValkyrieFortniteToolset.DeviceToolset.GetBindingOptions` | execute | `devicePath` |
| `ValkyrieFortniteToolset.DeviceToolset.GetClassicDeviceOptionValues` | read | `devicePath`, `optionName` |
| `ValkyrieFortniteToolset.DeviceToolset.GetDeviceProperties` | execute | `device`, `propertyNames` |
| `ValkyrieFortniteToolset.DeviceToolset.ListClassicDeviceOptions` | read | `devicePath` |
| `ValkyrieFortniteToolset.DeviceToolset.ListDeviceAssets` | execute | none |
| `ValkyrieFortniteToolset.DeviceToolset.ListDeviceProperties` | execute | `device` |
| `ValkyrieFortniteToolset.DeviceToolset.ListEventBindings` | execute | `devicePath` |
| `ValkyrieFortniteToolset.DeviceToolset.PlaceDevice` | execute | `assetPath`, `transform` |
| `ValkyrieFortniteToolset.DeviceToolset.RemoveEventBinding` | execute | `sourceDevicePath`, `sourceEvent`, `targetDevicePath`, `targetFunction` |
| `ValkyrieFortniteToolset.DeviceToolset.SetClassicDeviceOption` | write | `devicePath`, `optionName`, `value` |
| `ValkyrieFortniteToolset.DeviceToolset.SetDeviceProperty` | execute | `device`, `propertyName`, `value` |

### ValkyrieFortniteToolset.SessionToolset

9 tools; category `sessions`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `ValkyrieFortniteToolset.SessionToolset.GetClientLogEntries` | read | `pattern` |
| `ValkyrieFortniteToolset.SessionToolset.GetGameState` | read | none |
| `ValkyrieFortniteToolset.SessionToolset.GetSessionStatus` | read | none |
| `ValkyrieFortniteToolset.SessionToolset.GetVerseOutput` | read | none |
| `ValkyrieFortniteToolset.SessionToolset.PushChanges` | execute | none |
| `ValkyrieFortniteToolset.SessionToolset.StartGame` | execute | none |
| `ValkyrieFortniteToolset.SessionToolset.StartSession` | execute | none |
| `ValkyrieFortniteToolset.SessionToolset.StopGame` | execute | none |
| `ValkyrieFortniteToolset.SessionToolset.StopSession` | execute | none |

### ValkyrieToolset.EntityToolset

15 tools; category `scene-graph`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `ValkyrieToolset.EntityToolset.AddComponent` | execute | `entity`, `componentClass` |
| `ValkyrieToolset.EntityToolset.CreateEntity` | execute | `entityClass`, `transform` |
| `ValkyrieToolset.EntityToolset.DeleteEntity` | execute | `entity` |
| `ValkyrieToolset.EntityToolset.FindEntities` | execute | none |
| `ValkyrieToolset.EntityToolset.GetComponentProperty` | execute | `component`, `propertyName` |
| `ValkyrieToolset.EntityToolset.GetComponents` | execute | `entity` |
| `ValkyrieToolset.EntityToolset.GetEntityTransform` | execute | `entity` |
| `ValkyrieToolset.EntityToolset.ListComponentClasses` | execute | none |
| `ValkyrieToolset.EntityToolset.ListComponentProperties` | execute | `component` |
| `ValkyrieToolset.EntityToolset.ListEntityClasses` | execute | none |
| `ValkyrieToolset.EntityToolset.RemoveComponent` | execute | `entity`, `componentClass` |
| `ValkyrieToolset.EntityToolset.RenameEntity` | execute | `entity`, `newName` |
| `ValkyrieToolset.EntityToolset.ReparentEntity` | execute | `entity` |
| `ValkyrieToolset.EntityToolset.SetComponentProperty` | execute | `component`, `propertyName`, `value` |
| `ValkyrieToolset.EntityToolset.SetEntityTransform` | execute | `entity`, `transform` |

### ValkyrieToolset.PrefabToolset

8 tools; category `scene-graph`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `ValkyrieToolset.PrefabToolset.ApplyPrefabEdits` | execute | `prefab` |
| `ValkyrieToolset.PrefabToolset.BreakPrefabInstance` | execute | `entity` |
| `ValkyrieToolset.PrefabToolset.CreatePrefab` | execute | `folderPath`, `assetName` |
| `ValkyrieToolset.PrefabToolset.CreatePrefabFromEntities` | execute | `entities`, `folderPath`, `assetName` |
| `ValkyrieToolset.PrefabToolset.GetPrefab` | execute | `prefab` |
| `ValkyrieToolset.PrefabToolset.GetPrefabForEntity` | execute | `entity` |
| `ValkyrieToolset.PrefabToolset.GetPrefabOverrides` | execute | `entity` |
| `ValkyrieToolset.PrefabToolset.ResetPrefabInstance` | execute | `entity` |

### ValkyrieToolset.ValkyriePythonToolset

2 tools; category `scripting`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `ValkyrieToolset.ValkyriePythonToolset.EnablePythonForMainProject` | execute | none |
| `ValkyrieToolset.ValkyriePythonToolset.IsPythonReadyForMainProject` | execute | none |

### VerseFieldsToolset.VerseFieldsToolset

7 tools; category `ui`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `VerseFieldsToolset.VerseFieldsToolset.AddVerseField` | write | `widgetBlueprint`, `fieldName`, `spec` |
| `VerseFieldsToolset.VerseFieldsToolset.BindWidgetPropertyToVerseField` | write | `widgetBlueprint`, `verseFieldName`, `targetWidget`, `widgetPropertyPath` |
| `VerseFieldsToolset.VerseFieldsToolset.DuplicateVerseField` | write | `widgetBlueprint`, `fieldName`, `newName` |
| `VerseFieldsToolset.VerseFieldsToolset.EditVerseField` | write | `widgetBlueprint`, `fieldName`, `spec`, `newName` |
| `VerseFieldsToolset.VerseFieldsToolset.GetSupportedVerseFieldTypes` | read | none |
| `VerseFieldsToolset.VerseFieldsToolset.ListVerseFields` | read | `widgetBlueprint` |
| `VerseFieldsToolset.VerseFieldsToolset.RemoveVerseField` | write | `widgetBlueprint`, `fieldName` |

### VerseToolset.VerseToolset

11 tools; category `other`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `VerseToolset.VerseToolset.BuildAll` | execute | none |
| `VerseToolset.VerseToolset.Copy` | write | `sourcePath`, `destPath`, `bRecursive` |
| `VerseToolset.VerseToolset.CreateDirectory` | write | `path` |
| `VerseToolset.VerseToolset.Delete` | write | `path`, `bRecursive` |
| `VerseToolset.VerseToolset.FileTree` | read | `path` |
| `VerseToolset.VerseToolset.Grep` | read | `pattern`, `bRegex`, `bCaseSensitive`, `pathGlob` |
| `VerseToolset.VerseToolset.ListFiles` | read | `path`, `bRecursive` |
| `VerseToolset.VerseToolset.Move` | write | `sourcePath`, `destPath` |
| `VerseToolset.VerseToolset.ReadFile` | read | `path` |
| `VerseToolset.VerseToolset.Replace` | write | `path`, `oldString`, `newString` |
| `VerseToolset.VerseToolset.WriteFile` | write | `path`, `content`, `bCreateIfMissing` |

### WidgetAnimationToolset.WidgetAnimationToolset

10 tools; category `ui`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `WidgetAnimationToolset.WidgetAnimationToolset.AddWidgetToAnimation` | write | `widgetBlueprint`, `animation`, `objectToBind` |
| `WidgetAnimationToolset.WidgetAnimationToolset.CreateWidgetAnimation` | write | `widgetBlueprint`, `animationName` |
| `WidgetAnimationToolset.WidgetAnimationToolset.FindWidgetAnimation` | read | `widgetBlueprint`, `animationName` |
| `WidgetAnimationToolset.WidgetAnimationToolset.GetWidgetAnimationBindings` | read | `animation` |
| `WidgetAnimationToolset.WidgetAnimationToolset.ListWidgetAnimations` | read | `widgetBlueprint` |
| `WidgetAnimationToolset.WidgetAnimationToolset.RemoveWidgetAnimation` | write | `widgetBlueprint`, `animation` |
| `WidgetAnimationToolset.WidgetAnimationToolset.RemoveWidgetBinding` | write | `animation`, `bindingGuid` |
| `WidgetAnimationToolset.WidgetAnimationToolset.RenameWidgetAnimation` | write | `widgetBlueprint`, `animation`, `newName` |
| `WidgetAnimationToolset.WidgetAnimationToolset.SetWidgetAnimationDisplayLabel` | write | `animation`, `displayLabel` |
| `WidgetAnimationToolset.WidgetAnimationToolset.SetWidgetAnimationLength` | write | `animation`, `lengthSeconds` |

### WidgetStaticAnalysisToolset.WidgetStaticAnalysisToolset

5 tools; category `ui`.

| Exact tool FQN | Native access mode | Required input arguments |
|---|---|---|
| `WidgetStaticAnalysisToolset.WidgetStaticAnalysisToolset.DescribeWidget` | read | `widgetBlueprint` |
| `WidgetStaticAnalysisToolset.WidgetStaticAnalysisToolset.GetViewModelConnectionMap` | read | `viewModelClass` |
| `WidgetStaticAnalysisToolset.WidgetStaticAnalysisToolset.GetWidgetConnectionMap` | read | `widgetBlueprint` |
| `WidgetStaticAnalysisToolset.WidgetStaticAnalysisToolset.GetWidgetTreeDepth` | read | `widgetBlueprint` |
| `WidgetStaticAnalysisToolset.WidgetStaticAnalysisToolset.TraceWidgetPropertyOverrides` | read | `widgetBlueprint` |
