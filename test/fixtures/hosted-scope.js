// Test helper: make an inert hosted mock speak the VISL-568 scope contract. tools/list advertises
// resolve_scope on playtest_run_create; resolve_scope: true answers project_scope (and is not recorded
// as a create); a create answers project_scope beside its run. The scope is the one requested.
export function withProjectScope(hosted, { scopeFor = args => ({ org_id: args.org_id || 'fixture-org', project_id: args.project_id }) } = {}) {
  const inner = hosted.call;
  hosted.call = async function (name, args) {
    if (name === 'playtest_run_create' && args?.resolve_scope === true) return { project_scope: scopeFor(args) };
    const result = await inner.call(this, name, args);
    if (name === 'playtest_run_create' && result && typeof result === 'object' && !result.project_scope) return { ...result, project_scope: { org_id: args.org_id, project_id: args.project_id } };
    return result;
  };
  hosted.toolInputSchema ??= async name => (name === 'playtest_run_create' ? { type: 'object', properties: { resolve_scope: { type: 'boolean' } } } : null);
  return hosted;
}
