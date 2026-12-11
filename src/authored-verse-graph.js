// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
import { buildGraph } from './verse-graph/graph.js';
import { parseVerse } from './verse-graph/parser.js';
import { verseGraphPanelData } from './verse-graph/panel.js';
import { projectVerseGraphPanel } from '../scripts/project-verse-graph-snapshot.mjs';

/** Build from the same bytes whose hashes were accepted for the authored manifest. */
export function authoredGraphSnapshot(files, sha256, now) {
  const parsed = [...files.values()]
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(file => parseVerse(file.text, file.path));
  return projectVerseGraphPanel(verseGraphPanelData(buildGraph(parsed)), {
    indexed_at: new Date(now).toISOString(),
    source_revision: { kind: 'sha256', value: sha256 },
  });
}
