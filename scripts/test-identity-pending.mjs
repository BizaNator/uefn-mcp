// Regression test for the pending-vs-mismatch split (vi-lead / verse-cortex blocker 2).
import { classifyLogText } from '../src/log-identity.js';

const STARTUP = `LogSolaris: Successfully wrote amalgamated digest: C:/.../Saved/VerseProject/FortniteGame/Verse/Verse.digest.verse`;
const OTHER   = `LogSolaris: Successfully wrote amalgamated digest: C:/.../Saved/VerseProject/SomeOtherProject/Verse/Verse.digest.verse`;
const OURS    = `LogSolaris: Successfully wrote amalgamated digest: C:/.../Saved/VerseProject/MyProject/Verse/Verse.digest.verse`;

let fail = 0;
const t = (label, cond) => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) fail++; };

const a = classifyLogText(STARTUP, 'MyProject');
t('startup window: does not prove our project', a.provesProject === false);
t('startup window: recognised as base-game only', a.onlyBaseGame === true);
t('startup window: FortniteGame is the only project seen', a.projectsSeen.join() === 'FortniteGame');

const b = classifyLogText(OTHER, 'MyProject');
t('stranger log: does not prove ours', b.provesProject === false);
t('stranger log: NOT base-game-only (a real other project is present)', b.onlyBaseGame === false);
t('stranger log: names the other project', b.projectsSeen.includes('SomeOtherProject'));

const c = classifyLogText(OURS, 'MyProject');
t('our log: proves our project', c.provesProject === true);

console.log(fail ? `\nFAIL - ${fail} assertion(s)` : '\nPASS - startup window is distinguishable from a stranger log');
process.exit(fail ? 1 : 0);
