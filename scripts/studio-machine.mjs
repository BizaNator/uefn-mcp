import { DEFAULT_HOSTED_MCP_URL, resolveHostedAccessToken } from '../src/hosted-mcp-client.js';
import { oauthTokenPresent } from '../src/hosted-mcp-oauth.js';
import { createMachineCheckin, machineOauthStorePath, runMachineResident } from '../src/studio-machine-resident.js';

if (process.platform !== 'win32') {
  console.error('The Studio Machines resident requires Windows.');
  process.exitCode = 1;
} else {
  const [mode] = process.argv.slice(2);
  if (mode === '--sign-in') {
    const url = DEFAULT_HOSTED_MCP_URL;
    const auth = await resolveHostedAccessToken({
      url, key: '', oauth: { issuer: new URL(url).origin, storePath: machineOauthStorePath },
    }).catch(() => null);
    console.log(auth?.ok ? 'UEFNMCP Studio sign-in ready.' : 'UEFNMCP Studio sign-in failed.');
    if (!auth?.ok) process.exitCode = 1;
  } else if (!mode) {
    const checkin = createMachineCheckin();
    const controller = new AbortController();
    process.once('SIGINT', () => controller.abort());
    process.once('SIGTERM', () => controller.abort());
    await runMachineResident({ checkin: () => oauthTokenPresent(machineOauthStorePath) && checkin(), signal: controller.signal });
  } else {
    console.error('Usage: node scripts/studio-machine.mjs [--sign-in]');
    process.exitCode = 1;
  }
}
