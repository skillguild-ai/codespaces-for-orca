// For the test of isQuiet and untilQuiet (helpers/quiet.js). Started with UV_THREADPOOL_SIZE=1: a pbkdf2, which
// they do not count, holds the only thread of the pool, and the file named in the first argument is closed behind it.
// Says as JSON what was under way when the wait began, what isQuiet said then, and whether the close had ended once
// untilQuiet came to rest.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { isQuiet, untilQuiet } from '../../helpers/quiet.js';

const handle = await fs.promises.open(process.argv[2], 'r');
// The request of the open is still listed for a turn after it ended: so that only the close is under way below.
while (process.getActiveResourcesInfo().includes('FSReqPromise')) await new Promise((resolve) => setImmediate(resolve));
crypto.pbkdf2('a password', 'a salt', 4_000_000, 8, 'sha256', () => {});
let closed = false;
handle.close().then(() => {
  closed = true;
});
const underWay = process.getActiveResourcesInfo();
const quietAtStart = isQuiet();
await untilQuiet('the end of the close');
process.stdout.write(`${JSON.stringify({ underWay, quietAtStart, closed })}\n`);
