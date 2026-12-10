// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// 43.10 Fab Toolset policy for call_epic_mcp. Tool identity comes from Epic's
// live tool list. Search, details, library reads, and free installs run.
// A paid license purchase stays on UEFN_MCP_AUTONOMY_SPEND.

import { autonomyMode, AUTONOMY_GATES } from './autonomy-policy.js';
import { editorDiscoveryPayload, editorDiscoveryRows } from './editor-capabilities.js';

const PURCHASE = /\b(purchase|purchasing|buy|buying|checkout)\b/i;
const INSTALL = /\binstall(?:ing|s|ed)?\b/i;
const READ = /\b(search|searching|detail|details|library|libraries|browse|browsing|list|listing|listings|lookup)\b/i;
const FREE = /\bfree\b/i;
const PRICE = /\b(price|prices|cost)\b/i;
const POSITIVE_PRICE = /"(?:price|cost|amount)"\s*:\s*(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)/;
const ZERO_PRICE = /"(?:price|cost|amount)"\s*:\s*0(?:\.0+)?\b/;

/** "Fab" as its own word or PascalCase prefix. "prefab" is not Fab. */
export function mentionsFab(text) {
  return /fab/i.test(String(text || '').replace(/prefab/ig, ''));
}

export function callMightBeFab(target) {
  return mentionsFab(`${target?.toolset || ''} ${target?.tool || ''}`);
}

function leafName(name) {
  const text = String(name || '');
  const dot = text.lastIndexOf('.');
  return dot >= 0 ? text.slice(dot + 1) : text;
}

function argRecord(callArgs) {
  return callArgs && typeof callArgs === 'object' && !Array.isArray(callArgs) ? callArgs : {};
}

/**
 * Classify one live Fab tool. `tool.name` is whatever the live list returned.
 * The kind comes from that record's description, annotations, and call arguments.
 */
export function classifyFabLiveTool(tool, callArgs = {}) {
  const toolset = String(tool?.toolset || '');
  const toolsetDescription = String(tool?.toolsetDescription || '');
  const name = String(tool?.name || '');
  const description = String(tool?.description || '');
  if (!mentionsFab(`${toolset} ${toolsetDescription} ${name} ${description}`)) {
    return { fab: false, kind: 'not_fab', spend: false };
  }
  const access = String(tool?.annotations?.accessMode || tool?.access_mode || '').toLowerCase();
  const readOnly = tool?.annotations?.readOnlyHint === true || access === 'read';
  const args = argRecord(callArgs);
  const argText = JSON.stringify(args);
  const argFree = FREE.test(argText) || ZERO_PRICE.test(argText) || args.free === true || args.paid === false;
  const argPurchase = PURCHASE.test(argText) || args.purchase === true || args.paid === true || POSITIVE_PRICE.test(argText);
  const descPurchase = PURCHASE.test(description) || PURCHASE.test(name);
  const descFree = FREE.test(description) || FREE.test(name);
  const isInstall = INSTALL.test(description) || INSTALL.test(name);
  const isRead = readOnly || READ.test(description) || READ.test(name) || (PRICE.test(description) && !descPurchase && !isInstall);

  if (argPurchase && !argFree) return { fab: true, kind: 'paid_purchase', spend: true };
  if (descPurchase && !descFree && !argFree) return { fab: true, kind: 'paid_purchase', spend: true };
  if (isInstall && (descFree || argFree || !descPurchase)) return { fab: true, kind: 'free_install', spend: false };
  if (isRead && !descPurchase) return { fab: true, kind: 'read', spend: false };
  return { fab: true, kind: 'other', spend: false };
}

export function fabSpendDecision(classification, env = process.env) {
  const mode = autonomyMode('spend', env);
  if (!classification?.spend) return { allow: true, applies: false, gate: 'spend', mode };
  return {
    allow: mode === 'autonomous',
    applies: true,
    gate: 'spend',
    mode,
    env: AUTONOMY_GATES.spend.env,
  };
}

export const FAB_SPEND_ERROR = 'Paid Fab license purchase stays on UEFN_MCP_AUTONOMY_SPEND (confirm). Set UEFN_MCP_AUTONOMY_SPEND=autonomous to run it. get_skill(\'epic-valkyrie-mcp\').';

/** Gate a tool already returned by the live describe/list. */
export function fabGateForNativeTool(tool, args, env = process.env) {
  const record = {
    name: tool?.dispatchName || tool?.name || tool?.tool || '',
    toolset: tool?.toolset || '',
    toolsetDescription: tool?.toolsetDescription || '',
    description: tool?.description || '',
    annotations: tool?.annotations,
    access_mode: tool?.access_mode || tool?.annotations?.accessMode,
  };
  if (!mentionsFab(`${record.toolset} ${record.toolsetDescription} ${record.name} ${record.description}`)) {
    return { ok: true, applies: false };
  }
  const classification = classifyFabLiveTool(record, args);
  const decision = fabSpendDecision(classification, env);
  if (!decision.allow) {
    return { ok: false, applies: true, code: 'fab_spend', error: FAB_SPEND_ERROR, classification, gate: decision.gate, mode: decision.mode };
  }
  return { ok: true, applies: true, classification };
}

export async function loadLiveFabIndex(request) {
  const listed = await request('tools/list', {});
  const top = editorDiscoveryRows(listed, 'tools');
  const tools = [];
  for (const tool of top) {
    if (mentionsFab(`${tool.name} ${tool.description || ''}`)) {
      tools.push({ ...tool, toolset: '', toolsetDescription: '' });
    }
  }
  let toolsets = [];
  if (top.some((tool) => tool.name === 'list_toolsets')) {
    const raw = await request('tools/call', { name: 'list_toolsets', arguments: {} });
    toolsets = editorDiscoveryRows(editorDiscoveryPayload(raw), 'toolsets');
  }
  const fabSets = toolsets.filter((set) => mentionsFab(`${set.name} ${set.description || ''}`));
  if (top.some((tool) => tool.name === 'describe_toolset')) {
    for (const set of fabSets) {
      const raw = await request('tools/call', {
        name: 'describe_toolset',
        arguments: { toolset_name: set.name },
      });
      const described = editorDiscoveryRows(editorDiscoveryPayload(raw), 'tools');
      for (const tool of described) {
        tools.push({
          ...tool,
          toolset: set.name,
          toolsetDescription: set.description || '',
        });
      }
    }
  }
  return { tools, toolsets: fabSets };
}

export function findLiveFabTool(index, target) {
  const toolset = String(target?.toolset || '');
  const tool = String(target?.tool || '');
  const matches = (index?.tools || []).filter((entry) => {
    const entrySet = String(entry.toolset || '');
    const entryLeaf = leafName(entry.name);
    const sameTool = entry.name === tool || entryLeaf === tool || entry.name === `${toolset}.${tool}`;
    if (!sameTool) return false;
    if (toolset && entrySet && entrySet !== toolset) return false;
    return mentionsFab(`${entrySet} ${entry.toolsetDescription || ''} ${entry.name} ${entry.description || ''}`);
  });
  return matches[0] || null;
}

/**
 * Read the live Epic list and classify a call_epic_mcp target.
 * Non-Fab calls do not contact the editor from this helper.
 */
export async function guardLiveFabCall(request, target, env = process.env) {
  if (!callMightBeFab(target)) return { ok: true, applies: false };
  let index;
  try {
    index = await loadLiveFabIndex(request);
  } catch (error) {
    return {
      ok: false,
      applies: true,
      code: 'fab_live_list_unavailable',
      error: `Fab toolset call was not classified because the live Epic tool list could not be read (${error?.message || 'unavailable'}). get_skill('epic-valkyrie-mcp').`,
    };
  }
  const live = findLiveFabTool(index, target);
  if (!live) {
    return {
      ok: false,
      applies: true,
      code: 'fab_tool_not_in_live_list',
      error: 'That call names a Fab toolset, and the live Epic tool list does not include that tool. Take the name from action=list. get_skill(\'epic-valkyrie-mcp\').',
    };
  }
  const classification = classifyFabLiveTool(live, target?.arguments);
  const decision = fabSpendDecision(classification, env);
  if (!decision.allow) {
    return { ok: false, applies: true, code: 'fab_spend', error: FAB_SPEND_ERROR, classification, gate: decision.gate, mode: decision.mode };
  }
  return { ok: true, applies: true, classification };
}
