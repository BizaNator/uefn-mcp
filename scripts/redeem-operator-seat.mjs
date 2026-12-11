// Spawned locally by the desktop process. Standard input carries only the
// one-use receipt and hash. Authentication is loaded from the host's own
// installed, noninteractive sign-in by the normal hosted client.
import { redeemOperatorInput } from '../src/operator-seat.js';

try {
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 1024) throw new Error('invalid_receipt');
  }
  process.stdout.write(await redeemOperatorInput(JSON.parse(input)) ? 'yes\n' : 'no\n');
} catch {
  process.stdout.write('no\n');
  process.exitCode = 1;
}
