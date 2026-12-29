// For the test of untilAtRest (helpers/clock.js). Started with UV_THREADPOOL_SIZE=1: a pbkdf2, which untilAtRest
// does not count, holds the only thread of the pool, and the file named in the first argument is closed behind it.
// Says as JSON what was under way when the wait began, and whether the close had ended once it came to rest.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { untilAtRest } from '../../helpers/clock.js';

const handle = await fs.promises.open(process.argv[2], 'r');
crypto.pbkdf2('a password', 'a salt', 4_000_000, 8, 'sha256', () => {});
let closed = false;
handle.close().then(() => {
  closed = true;
});
const underWay = process.getActiveResourcesInfo();
await untilAtRest();
process.stdout.write(`${JSON.stringify({ underWay, closed })}\n`);
