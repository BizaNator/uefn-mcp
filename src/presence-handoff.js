import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Each message handler is installed before its corresponding request goes out.
export function expectPresenceMessage(endpoint, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('presence_handoff_timed_out')), 10_000);
    const receive = value => { if (value === message) finish(); };
    const closed = () => finish(new Error('presence_handoff_disconnected'));
    function finish(error) {
      clearTimeout(timer);
      endpoint.off('message', receive);
      endpoint.off('disconnect', closed);
      endpoint.off('error', closed);
      if (error) reject(error);
      else resolve();
    }
    endpoint.on('message', receive);
    endpoint.once('disconnect', closed);
    endpoint.once('error', closed);
  });
}

// Before the durable activation, the predecessor remains parked and can recover its custody.
export async function handoffPresence({ child, transaction, transfer, pid, idle, stop, log }) {
  let transferred = false;
  let committed = false;
  try {
    await expectPresenceMessage(child, 'ready');
    if (!await idle() || !transfer(pid, child.pid)) {
      throw new Error('presence_handoff_custody_changed');
    }
    transferred = true;
    const owned = expectPresenceMessage(child, 'owned');
    child.send('take');
    await owned;
    // The new process is loaded and owns the lock, but makes no check-in until activated.
    const activated = expectPresenceMessage(child, 'activated');
    await Promise.all([transaction.commit(), activated]);
    committed = true;
    await transaction.finish();
    stop();
    child.unref();
  } catch (error) {
    if (committed || existsSync(join(transaction.exchange, 'activate'))) {
      // The durable activation may already have admitted work in the new process.
      log('update=activation_receipt_unavailable');
      stop();
      child.unref();
      return;
    }
    if (transferred && !transfer(child.pid, pid)) {
      log('update=presence_custody_recovery_required');
      stop();
    }
    if (child.connected) child.disconnect();
    child.kill();
    throw error;
  }
}
