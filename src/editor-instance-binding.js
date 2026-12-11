// Hosted relay callbacks must hit the editor instance that was registered.
// A second UEFN process, the Python relay, or an Unreal connector must not
// supply probe, capture, or playtest evidence under another project's id.
import { dirname } from 'node:path';

export const UEFN_INSTANCE_TOOLS = Object.freeze([
  'placement_probe',
  'review_placement',
  'review_scene',
  'run_playtest',
  'playtest_status',
  'stop_playtest',
]);

const UEFN_ONLY = new Set(UEFN_INSTANCE_TOOLS);

export function refusal(code) {
  const error = new Error(code);
  error.refusedBeforeEffect = true;
  return error;
}

export function normalizeProjectPath(value) {
  return String(value || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
}

export function clientToolsForEngine(tools, engine) {
  if (engine === 'uefn') return tools;
  if (engine !== 'unreal') throw refusal('invalid_editor_engine');
  return tools.filter(tool => !UEFN_ONLY.has(tool.name));
}

export function assertClientToolSupported(engine, tool) {
  if (engine !== 'uefn' && UEFN_ONLY.has(tool)) throw refusal('client_tool_unsupported_for_editor');
}

export function editorBindingFrom(relay) {
  const instance = relay.client?.instance || {};
  return {
    engine: relay.engine,
    processId: instance.processId,
    ...(relay.runtime ? { editorRuntimeId: relay.runtime.id, processStartedFileTime: relay.runtime.fileTime } : {}),
    projectName: instance.projectName || '',
    projectFile: instance.projectFile || '',
    projectDirectory: instance.projectDirectory || '',
    project_id: relay.scope?.project_id,
    org_id: relay.scope?.org_id,
  };
}

export function registeredProjectRoot(binding) {
  if (binding?.projectDirectory) return binding.projectDirectory;
  if (binding?.projectFile) return dirname(binding.projectFile);
  return '';
}

export function pythonRelayMatches(result, binding) {
  const pid = Number(result?.pid);
  const expectedPid = Number(binding?.processId);
  if (!Number.isInteger(pid) || pid < 1 || pid !== expectedPid) return false;
  const dir = normalizeProjectPath(result?.project_dir);
  const root = normalizeProjectPath(registeredProjectRoot(binding));
  return Boolean(dir && root && dir === root);
}

export function assertPythonIdentity(result, binding) {
  if (!pythonRelayMatches(result, binding)) throw refusal('editor_transport_not_bound');
}

/** Real captures also carry executable, rect, and owner_chain. The next capture accepts only these three. */
export function projectCaptureWindow(window) {
  if (!window) return undefined;
  const selected = {};
  for (const key of ['hwnd', 'pid', 'process_started']) if (window[key] !== undefined) selected[key] = window[key];
  return selected;
}

export function assertBoundCapture(frame, binding, source) {
  if (source !== 'uefn') throw refusal('capture_not_bound_to_editor');
  const pid = Number(frame?.out?.window?.pid);
  if (!Number.isInteger(pid) || pid < 1 || pid !== Number(binding?.processId) ||
      (binding.processStartedFileTime && frame.out.window.process_started !== binding.processStartedFileTime)) {
    throw refusal('capture_process_not_bound');
  }
}

export function boundPreflightPath(requested, binding) {
  const root = registeredProjectRoot(binding);
  if (!root) throw refusal('preflight_project_not_bound');
  if (requested === undefined || requested === '') return root;
  if (normalizeProjectPath(requested) !== normalizeProjectPath(root)) throw refusal('preflight_project_not_bound');
  return root;
}

export function assertRunProject(scope, binding) {
  if (!binding) return;
  if (!scope || scope.project_id !== binding.project_id) throw refusal('run_project_mismatch');
}
