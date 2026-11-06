import { canonicalJson, nativeInputSchema, schemaSha256 } from './epic-native-tools.js';
import { editorDiscoveryPayload, editorDiscoveryRows } from './editor-capabilities.js';
import { detectProjectIdentity } from './project-identity.js';

export function editorIdentity(client) {
  const instance = client.instance;
  if (!instance || !instance.processId || !(instance.projectName || instance.projectFile || instance.projectDirectory)) throw new Error('live_editor_project_identity_required');
  return canonicalJson({ serverInfo: client.serverInfo || null, instance });
}
export async function assertFreshEditor(client, expected) {
  client.connected = false; // Same MCP session; never discard it and retry against a new editor.
  await client.connect();
  if (editorIdentity(client) !== expected) throw new Error('native_editor_identity_changed');
}
export async function bindEditorProject(client, hosted, requested) {
  editorIdentity(client);
  const i = client.instance;
  const claim = detectProjectIdentity({ env: { UEFN_PROJECT_PATH: i.projectFile || i.projectDirectory || '' }, editor: { project_dir: i.projectDirectory, project_name: i.projectName } });
  if (!claim) throw new Error('live_editor_project_identity_required');
  const { detected_from: _local, ...project } = claim;
  const identified = await hosted.call('project_identify', { ...(requested.org_id ? { org_id: requested.org_id } : {}), project: { ...project, source: 'editor' } });
  const actual = identified.project;
  if (identified.found !== true || !actual?.canonical_id || !identified.org_id) throw new Error('live_editor_project_resolution_failed');
  const normalized = value => String(value || '').toLowerCase().replace(/[{}\s-]/g, '');
  const allowed = [actual.canonical_id, claim.uefn_project_id, claim.island_code, claim.name].filter(Boolean).map(normalized);
  if (!allowed.includes(normalized(requested.project_id)) || (requested.org_id && identified.org_id !== requested.org_id)) throw new Error('selected_project_does_not_match_live_editor');
  return { project_id: actual.canonical_id, org_id: identified.org_id };
}
export async function validateLiveNativeTool(client, command, registeredSchema) {
  if (schemaSha256(registeredSchema) !== command.schema_sha256) throw new Error('native_capability_schema_changed');
  let tools = [], cursor;
  for (let page = 0; page < 8; page++) {
    const listed = await client.request('tools/list', cursor ? { cursor } : {});
    tools.push(...editorDiscoveryRows(listed, 'tools')); cursor = listed.nextCursor;
    if (!cursor) break;
  }
  if (cursor || !tools.some(t => t.name === 'describe_toolset') || !tools.some(t => t.name === 'call_tool')) throw new Error('native_catalog_unavailable');
  const described = await client.request('tools/call', { name: 'describe_toolset', arguments: { toolset_name: command.toolset } });
  const live = editorDiscoveryRows(editorDiscoveryPayload(described), 'tools').find(tool => tool.name === command.tool || tool.name === `${command.toolset}.${command.tool}`);
  if (!live || schemaSha256(live.inputSchema) !== command.schema_sha256) throw new Error('native_capability_schema_changed');
  nativeInputSchema(live.inputSchema).parse(command.arguments);
}
