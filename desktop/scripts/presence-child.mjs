// Local pipe between the desktop app and its own bundled presence process.
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function handleControl(stop, operation) {
  if (operation === 'resume') {
    stop.resumeAfterUpdate?.();
    return true;
  }
  if (operation === 'park') return (await stop.parkForUpdate?.()) === true;
  if (operation === 'stop' && (await stop.recheckUpdateIdle?.()) === true) {
    stop();
    return true;
  }
  return false;
}

async function run() {
  const { startMachinePresence } = await import(pathToFileURL(resolve('src/machine-presence.js')));
  const stop = await startMachinePresence({ tray: true });
  if (!stop) return;
  const keepAlive = setInterval(() => {}, 1 << 30);
  const control = createInterface({ input: process.stdin });
  let chain = Promise.resolve();
  let stopping = false;
  control.on('line', line => {
    const match = /^(\d{1,12}) (park|resume|stop)$/.exec(line);
    if (!match) return;
    chain = chain.then(async () => {
      if (stopping) return;
      const [, id, operation] = match;
      const ok = await handleControl(stop, operation).catch(() => false);
      stopping = ok && operation === 'stop';
      process.stdout.write(id + (ok ? ' ok\n' : ' busy\n'), () => {
        if (stopping) process.exit(0);
      });
    });
  });
  control.on('close', () => {
    // Keep a live editor's resident intact if the parent disappears; stop cleanly at idle.
    if (stopping) return;
    const timer = setInterval(async () => {
      if (stopping) return;
      if (await handleControl(stop, 'park').catch(() => false) &&
          await handleControl(stop, 'stop').catch(() => false)) {
        stopping = true;
        clearInterval(timer);
        clearInterval(keepAlive);
        process.exit(0);
      }
      await handleControl(stop, 'resume').catch(() => {});
    }, 10_000);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await run();
