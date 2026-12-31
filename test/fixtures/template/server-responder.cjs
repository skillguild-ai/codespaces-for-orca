// Preloaded via NODE_OPTIONS=--require into the Xtigervnc stand-in (server-program.cjs) for template background
// cleanup tests. Answers SIGUSR2 by writing to FIXTURE_SERVER_ALIVE while FIXTURE_OWNER still lives, and exits if
// FIXTURE_OWNER is gone so it never outlives the outer test process.
'use strict';
const fs = require('node:fs');

const isServer = (process.argv[1] || '').endsWith('server-program.cjs');
const aliveFile = process.env.FIXTURE_SERVER_ALIVE;
const owner = Number(process.env.FIXTURE_OWNER) || null;

function ownerLives() {
  if (owner === null) return true;
  try {
    process.kill(owner, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

if (isServer && aliveFile) {
  process.on('SIGUSR2', () => {
    if (!ownerLives()) process.exit(0);
    fs.appendFileSync(aliveFile, `alive ${process.pid}\n`);
  });
}

if (isServer && owner !== null) {
  setInterval(() => {
    if (!ownerLives()) process.exit(0);
  }, 20).unref();
}
