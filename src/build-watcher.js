import { watch, statSync, createReadStream } from 'fs';
import { createInterface } from 'readline';
import { CONFIG, editorLogPath } from './config.js';
import { parseVerseBuildLine, deduplicateErrors } from './error-parser.js';

const BUILD_START_RE = /GatherAllVersePackages\(\) took/;
const BUILD_SUCCESS_RE = /VerseBuild:\s*SUCCESS\s*--\s*Build complete/;
const BUILD_FAILED_RE = /Global Verse compile.*finished:\s*FAILED/;

/**
 * Watch the log file for the next build to complete.
 * Tails from current position and waits for build markers.
 * Returns a promise that resolves with build results or rejects on timeout.
 */
export function watchBuild(timeoutMs = CONFIG.watchTimeout) {
  return new Promise((resolve, reject) => {
    const logPath = editorLogPath();   // newest rotated editor log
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
            resolve({
              status,
              errors: deduplicateErrors(errors),
              warnings: deduplicateErrors(warnings),
              errorCount: deduplicateErrors(errors).length,
              warningCount: deduplicateErrors(warnings).length,
            });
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
