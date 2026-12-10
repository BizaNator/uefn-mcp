import { watch, statSync, createReadStream } from 'fs';
import { createInterface } from 'readline';
import { CONFIG } from './config.js';
import { parseVerseBuildLine, deduplicateErrors } from './error-parser.js';
import { resolveOwnEditorLog } from './log-identity.js';
import { annotateLeakedObjects, LEAKED_OBJECTS_RE } from './verse-push-warning.js';

const BUILD_START_RE = /GatherAllVersePackages\(\) took/;
// HAZARD (pre-existing, unchanged here): see the note in log-parser.js. This SUCCESS
// line is identical whether packages compiled or nothing was ingested, so a resolved
// `status: 'success'` here is advisory. Only the canary (client/canary_verdict.py) can
// tell you a compile actually occurred.
const BUILD_SUCCESS_RE = /VerseBuild:\s*SUCCESS\s*--\s*Build complete/;
const BUILD_FAILED_RE = /Global Verse compile.*finished:\s*FAILED/;

/**
 * Watch the log file for the next build to complete.
 * Tails from current position and waits for build markers.
 * Returns a promise that resolves with build results or rejects on timeout.
 */
export function watchBuild(timeoutMs = CONFIG.watchTimeout) {
  return new Promise((resolve, reject) => {
    // Watch the log belonging to OUR project, not merely the newest by mtime —
    // same instance-identity trap as get_build_status. Watching a stranger's log
    // means the next SUCCESS you see may be someone else's build entirely.
    let identity;
    try {
      identity = resolveOwnEditorLog();
    } catch (e) {
      reject(e);
      return;
    }
    const logPath = identity.path;
    let initialSize;

    try {
      initialSize = statSync(logPath).size;
    } catch {
      reject(new Error(`Log file not found: ${logPath}`));
      return;
    }

    let buildStarted = false;
    const errors = [];
    const warnings = [];
    let leakedLine = '';
    let watcher;
    let timeoutId;
    let processing = false;

    const cleanup = () => {
      if (watcher) { watcher.close(); watcher = null; }
      if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
    };

    timeoutId = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for build after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    const processNewLines = async () => {
      if (processing) return;
      processing = true;

      try {
        const currentSize = statSync(logPath).size;
        if (currentSize <= initialSize) {
          processing = false;
          return;
        }

        // Read only new content
        const stream = createReadStream(logPath, { start: initialSize, encoding: 'utf-8' });
        const rl = createInterface({ input: stream });

        for await (let line of rl) {
          line = line.replace(/\r$/, '');
          if (!leakedLine && LEAKED_OBJECTS_RE.test(line)) leakedLine = line;
          if (BUILD_START_RE.test(line)) {
            buildStarted = true;
            errors.length = 0;
            warnings.length = 0;
          }

          if (buildStarted) {
            const parsed = parseVerseBuildLine(line);
            if (parsed) {
              if (parsed.severity === 'error') errors.push(parsed);
              else warnings.push(parsed);
            }
          }

          if (BUILD_SUCCESS_RE.test(line) || BUILD_FAILED_RE.test(line)) {
            const status = BUILD_SUCCESS_RE.test(line) ? 'success' : 'failed';
            cleanup();
            resolve(annotateLeakedObjects({
              status,
              errors: deduplicateErrors(errors),
              warnings: deduplicateErrors(warnings),
              errorCount: deduplicateErrors(errors).length,
              warningCount: deduplicateErrors(warnings).length,
              logFile: logPath,
              projectName: identity.projectName,
              identityProven: identity.identityProven,
            }, leakedLine));
            return;
          }
        }

        initialSize = currentSize;
      } catch (err) {
        // File might be locked by UEFN, retry on next change
      }

      processing = false;
    };

    watcher = watch(logPath, { persistent: true }, () => {
      processNewLines();
    });

    // Also check immediately in case build already completed
    processNewLines();
  });
}
