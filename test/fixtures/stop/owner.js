// For the fixtures of test/stopped-runs.test.js: FIXTURE_OWNER is the pid of the test process that started the
// run, in a process group of its own. Once that process is gone, the fixture stops its own run as the limit would
// (SIGTERM to its group), so that its stop work lets go what it holds. This holds also when the owner was killed
// alone, with no stop work of its own, or crashed.
import fs from 'node:fs';
import path from 'node:path';

const owner = Number(process.env.FIXTURE_OWNER) || null;

/** Whether the owner is still there; with no owner, always. A zombie counts until its parent reaps it. */
export function ownerLives() {
  if (owner === null) return true;
  try {
    process.kill(owner, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM'; // there, as another user
  }
}

/**
 * From now on: once the owner is gone, this run is stopped. A test asks whether the fixture still stands with
 * owner.ping in FIXTURE_MARKS: it is answered with owner.pong only after the owner was found there; else the run
 * is stopped. The look comes again and again; it decides nothing.
 */
export function endsWithItsOwner() {
  if (owner === null) return;
  const marks = process.env.FIXTURE_MARKS;
  const [ping, pong] = ['owner.ping', 'owner.pong'].map((name) => path.join(marks, name));
  const look = setInterval(() => {
    const asked = fs.existsSync(ping); // first: a ping that came after the owner went finds it gone below
    if (!ownerLives()) {
      clearInterval(look);
      process.kill(0, 'SIGTERM'); // the group of this process: the run
      return;
    }
    if (asked) {
      fs.rmSync(ping, { force: true });
      fs.writeFileSync(pong, '');
    }
  }, 20);
  look.unref(); // it keeps nothing alive
}
