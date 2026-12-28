// How test/children.test.js, and the fixture arms-nested.js, start arms-on-stop.js: as a run of its own, with
// its member (group-member.js) in a detached group of its own. Both groups are owned from their start:
// - the fixture's group is armed to be killed at a stop of this process as soon as it starts;
// - a lifetime pipe that only this process holds is fd 4 of the fixture and the input of its member. When this
//   process ends, also by a stop that comes before the member said "ready", or by a kill that leaves it no
//   stop work, the pipe ends and both end with it. Once the member is ready, its group is armed too.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { endsWithTheRun, noted } from '../../helpers/waiting.js';
import { atEnd, until } from '../../helpers/world.js';

const ARMS = fileURLToPath(new URL('./arms-on-stop.js', import.meta.url));

/**
 * Starts arms-on-stop.js, and waits until it has armed its work and its group member answers. Gives what
 * it says, and a way to ask the member whether it lives.
 */
export async function startArming(t, mode) {
  // fd 3: the output of the member. fd 4: the lifetime pipe of the fixture and its member. Not the input of
  // the fixture: node ends the input of a child when that child exits, which would end its member too.
  const runner = spawn(process.execPath, [ARMS, mode], { detached: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
  // Armed at once: a stop of this process kills the fixture's group synchronously, also while the test waits.
  const endRunner = endsWithTheRun(t, runner.pid, atEnd);
  const lifetime = runner.stdio[4];
  let out = '';
  let err = '';
  let member = '';
  let memberGone = false;
  runner.stdout.setEncoding('utf8').on('data', (text) => (out += text));
  runner.stderr.setEncoding('utf8').on('data', (text) => (err += text));
  const memberPipe = runner.stdio[3];
  memberPipe.setEncoding('utf8').on('data', (text) => (member += text));
  // The pipe ends when all that held it, the fixture and the member, are gone.
  const pipeEnded = once(memberPipe, 'end').then(() => (memberGone = true));
  let exit = null;
  const exited = new Promise((resolve) => runner.once('exit', (code, signal) => resolve((exit = { code, signal }))));
  let group = null;
  let endMember = () => {};
  // Last at the end of the test, after the kills: the lifetime pipe ends, which ends a member that was never
  // armed; once it and the fixture are gone, the arms are taken back.
  atEnd(t, async () => {
    lifetime.destroy();
    await noted(pipeEnded, 'the pipe of the group member to end');
    endRunner();
    endMember();
  });
  const shown = () => `exit ${JSON.stringify(exit)}\nstdout:\n${out}\nstderr:\n${err}\nmember:\n${member}`;

  await until(() => exit !== null || (out.includes('\n') && member.includes('ready\n')), 'arms-on-stop.js to arm its work and its member to be ready, or its end');
  assert.equal(exit, null, `arms-on-stop.js stays until it is stopped\n${shown()}`);
  ({ group } = JSON.parse(out.split('\n')[0]));
  endMember = endsWithTheRun(t, group, atEnd);

  return {
    group,
    stop: (signal) => process.kill(-runner.pid, signal),
    ended: () => noted(exited, 'the end of arms-on-stop.js after the stop'),
    lines: () => out.split('\n').filter((line) => line !== '' && !line.startsWith('{')),
    shown,
    /** Asks the group member to answer: true when it answers, false when its pipe ends first. */
    async lives() {
      try {
        process.kill(-group, 'SIGUSR2');
      } catch (error) {
        // ESRCH: the group is gone. EPERM: macOS says so for a group that is left only as a zombie, which
        // cannot answer; a living process of our own would take the signal.
        if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error;
      }
      await until(() => memberGone || member.includes('alive\n'), 'the group member to answer, or its pipe to end');
      return member.includes('alive\n');
    },
  };
}
