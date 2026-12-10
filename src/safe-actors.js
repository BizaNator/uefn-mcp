// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Shared Python for "list every actor" snippets that run in the live editor.
// UEFN 44.00 crashes (access violation 0x28, FORT-1209377) when editor Python
// calls get_all_level_actors() or get_all_actors_of_class(world, Actor) on a
// large World Partition level. The helper in client/uefn_safe_actors.py queries
// by concrete class on 44.x and keeps the old calls on older builds. This
// module only loads that file once and applies the optional
// UEFN_MCP_ACTOR_ENUM override (auto | classwise | legacy).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PY_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'uefn_safe_actors.py');

export function actorEnumMode(env = process.env) {
  const v = String(env.UEFN_MCP_ACTOR_ENUM || 'auto').trim().toLowerCase();
  return v === 'legacy' || v === 'classwise' ? v : 'auto';
}

/** Python source defining _uefn_level_actors() and _uefn_find_actor_by_path(). */
export function safeActorsPython(env = process.env) {
  const body = readFileSync(PY_PATH, 'utf8');
  return body.replace(
    /^_UEFN_ACTOR_ENUM_MODE = "auto".*$/m,
    `_UEFN_ACTOR_ENUM_MODE = ${JSON.stringify(actorEnumMode(env))}`,
  );
}

export const SAFE_ACTORS_PY = safeActorsPython();
