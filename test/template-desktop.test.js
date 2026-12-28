// Issue 5, task 5.3: the desktop on the Codespace (spec template, "Desktop and Chrome are options";
// spec time-and-cost, "nobody at its desktop"). Seam: template/desktop.sh as a process of its own,
// the programs that it starts with their words, and what it leaves in its two folders. The programs
// are stand-ins (helpers/desktop-place.js): what a real X server, noVNC and jwm do is not shown here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeDesktopPlace, SERVER, THREE } from './helpers/desktop-place.js';
import { waitFor } from './helpers/template-place.js';
import { isAlive } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 240_000 }, work);
const onLinux = (name, work) => it(name, { timeout: 240_000, skip: process.platform !== 'linux' && 'only Linux tells a program that its parent died' }, work);
const modeOf = (file) => (fs.statSync(file).mode & 0o777).toString(8);
const passwordFile = (place) => path.join(place.home, '.local/state/orca-template/desktop/password');
const passwordOf = (place) => fs.readFileSync(passwordFile(place), 'utf8').replace(/\n$/, '');
const EIGHT = /^[A-Za-z0-9]{8}$/;
/** What stands behind this word: ['-auth', 'file'] gives 'file'. */
const after = (args, word) => (args.includes(word) ? args[args.indexOf(word) + 1] : undefined);
/** Nobody else can open it: it is closed itself, or a folder of this Codespace above it is. */
function isOnlyForMe(place, file) {
  for (let at = file; at.startsWith(`${place.root}/`); at = path.dirname(at)) if ((fs.statSync(at).mode & 0o077) === 0) return true;
  return false;
}
/** The input was seen: the file has this moment, to about 2 seconds. */
function assertMoment(place, moment, what) {
  const seen = place.seenInput();
  assert.ok(seen !== null && Math.abs(seen - moment) <= 2500, `${what}: ${seen === null ? 'no file' : `${Math.round(seen - moment)} ms beside it`}`);
}
/** An old file desktop-input, from before this desktop. */
function oldInput(place) {
  const at = new Date(Date.now() - 3600_000);
  fs.mkdirSync(place.state, { recursive: true });
  fs.writeFileSync(place.input, '');
  fs.utimesSync(place.input, at, at);
  return place.seenInput();
}

describe('desktop.sh: only one, for as long as it lives', { concurrency: 3 }, () => {
  test('it holds its lock while it runs, and a second one ends at once with code 0 and starts nothing', async (t) => {
    const place = await makeDesktopPlace(t);
    const first = place.desktop();
    const before = await place.up();
    assert.equal(await place.lockIsFree(), false);

    await place.ends('bash', [place.script('desktop.sh'), place.state]); // it ends by itself, with exit code 0

    await place.looks();
    assert.ok(isAlive(first.pid), 'the first one runs on');
    assert.deepEqual(await place.up(), before);
    assert.deepEqual(THREE.map((name) => place.starts(name).length), [1, 1, 1]);
  });

  test('killed: the lock is free at once, while what it started and a program in the desktop still run', async (t) => {
    const place = await makeDesktopPlace(t);
    place.does('jwm', place.LEAVES);
    // Its pause between two looks (`sleep 10` in desktop.sh) waits at its entry: it is killed in the middle of it.
    const pause = place.holdSleeps('10');
    const { pid } = place.desktop();
    await place.up();
    // jwm counts as running from its first line on, before it has started the program.
    await waitFor(() => place.leftRunning().length > 0, 'the program in the desktop to be started');
    const [left] = place.leftRunning();
    const [held] = await waitFor(() => pause.held().length > 0 && pause.held(), 'the pause after its first look to begin');
    const sleeper = (await place.processes()).find((each) => each.pid === held);
    assert.equal(sleeper?.parent, pid, `what runs now for desktop.sh is its pause: ${JSON.stringify(sleeper)}`);
    assert.equal(await place.lockIsFree(), false);

    await place.end(pid);

    assert.ok(isAlive(left), 'the program in the desktop runs');
    assert.ok(isAlive(held), 'its pause still waits');
    assert.equal(await place.lockIsFree(), true, 'the lock is free, though the pause that desktop.sh began still runs');
    pause.letGo();
  });

  for (const signal of ['SIGTERM', 'SIGKILL']) {
    onLinux(`ended with ${signal}: the server ends too`, async (t) => {
      const place = await makeDesktopPlace(t);
      const { pid } = place.desktop();
      const { [SERVER]: server } = await place.up();

      await place.end(pid, signal);

      await waitFor(() => !isAlive(server), 'the server to end');
    });
  }
});

describe('desktop.sh: the password', { concurrency: 3 }, () => {
  test('a new one is 8 letters and digits, for this user only, and another Codespace has another one', async (t) => {
    const found = [];
    for (const place of [await makeDesktopPlace(t), await makeDesktopPlace(t)]) {
      place.desktop();
      await place.up();
      assert.match(passwordOf(place), EIGHT);
      assert.equal(modeOf(passwordFile(place)), '600');
      assert.equal(modeOf(path.dirname(passwordFile(place))), '700', 'its folder');
      found.push(passwordOf(place));
    }
    assert.notEqual(found[0], found[1]);
  });

  for (const [what, text] of [['with a line end', 'Kept4You\n'], ['without a line end', '01234567']]) {
    test(`one that is there stays, ${what}, and is closed to others`, async (t) => {
      const place = await makeDesktopPlace(t);
      place.write(passwordFile(place), text, { mode: 0o644 });
      fs.chmodSync(path.dirname(passwordFile(place)), 0o755);

      place.desktop();
      await place.up();

      assert.equal(passwordOf(place), text.trim());
      assert.equal(modeOf(passwordFile(place)), '600');
      assert.equal(modeOf(path.dirname(passwordFile(place))), '700', 'its folder');
    });
  }

  test('what is not 8 letters and digits is replaced', async (t) => {
    const place = await makeDesktopPlace(t);
    const bad = {
      'empty': '', 'only a line end': '\n', '7 characters': 'abcdef1\n', '9 characters': 'abcdefgh1\n', 'a sign': 'abcd-123\n',
      'a space': 'abcd 123\n', 'letters that are not ours': 'äbcdéfgh\n', 'a second line': 'abcd1234\nabcd1234\n',
    };
    for (const [what, text] of Object.entries(bad)) {
      place.write(passwordFile(place), text, { mode: 0o600 });

      const { pid } = place.desktop();
      await place.up();

      assert.match(passwordOf(place), EIGHT, what);
      assert.ok(!text.split('\n').includes(passwordOf(place)), `${what}: a new one`);
      assert.equal(modeOf(passwordFile(place)), '600', what);
      await place.stop();
      assert.ok(!isAlive(pid));
    }
  });

  test('the server gets it from tigervncpasswd, in a file for this user only', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();

    assert.ok(place.starts('tigervncpasswd').length > 0);
    for (const { args } of place.starts('tigervncpasswd')) assert.deepEqual(args, ['-f']);
    const file = after(place.starts(SERVER)[0].args, '-PasswordFile');
    assert.ok(file, 'the server is told a file');
    // The stand-in for tigervncpasswd changed the highest bit of each byte.
    assert.equal(Buffer.from(fs.readFileSync(file).map((byte) => byte ^ 0x80)).toString('latin1'), passwordOf(place));
    assert.equal(modeOf(file), '600');
  });

  test('it stands nowhere else: in no word of a program, no log, no note and no other file, also after a failure', async (t) => {
    const place = await makeDesktopPlace(t);
    place.does('server', `[ -e ${place.mark('better')} ] || { echo "no server yet: $*" >&2; exit 1; }`);
    place.desktop();
    await waitFor(() => place.notes().desktop, 'the note that the server does not start');
    const looked = [JSON.stringify(place.notes())];
    place.letGo('better');
    await place.up();
    const password = passwordOf(place);
    assert.match(password, EIGHT);

    looked.push(place.saidBy('starts'), JSON.stringify(await place.processes()));
    for (const folder of [place.home, place.work, place.at('tmp')]) {
      for (const name of fs.readdirSync(folder, { recursive: true })) {
        const file = path.join(folder, name);
        if (file !== passwordFile(place) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) looked.push(`${file}: ${fs.readFileSync(file, 'latin1')}`);
      }
    }
    for (const text of looked) assert.ok(!text.includes(password), `the password stands in ${text.slice(0, 300)}`);
  });
});

describe('desktop.sh: the three programs', { concurrency: 3 }, () => {
  test('the server opens no port, only a socket for this user, and asks for the password', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();

    const [{ args }] = place.starts(SERVER);
    assert.ok(args.includes(':1'), args.join(' '));
    assert.equal(after(args, '-rfbport'), '-1');
    assert.equal(after(args, '-SecurityTypes'), 'VncAuth');
    assert.equal(after(args, '-nolisten'), 'tcp');
    assert.ok(fs.statSync(after(args, '-auth')).size > 0, 'the file for -auth has something in it');
    const socket = after(args, '-rfbunixpath');
    assert.ok(fs.statSync(socket).isSocket());
    assert.ok(isOnlyForMe(place, socket), 'nobody else can open the socket');
  });

  test('websockify gives noVNC and the socket of the server to 127.0.0.1:6080 and to nobody else', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();

    const [{ args }] = place.starts('websockify');
    const words = args.flatMap((word) => (word.startsWith('--') ? word.split(/=(.*)/s).slice(0, 2) : [word]));
    assert.equal(after(words, '--web'), path.join(place.imageFolder, 'novnc'));
    assert.equal(after(words, '--unix-target'), after(place.starts(SERVER)[0].args, '-rfbunixpath'));
    assert.deepEqual(words.filter((word) => /^\S*?:?\d+$/.test(word)), ['127.0.0.1:6080'], 'the only address');
  });

  test('jwm gets the menu of the image', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up(); // the stand-in for jwm stays only when it reaches the server

    assert.equal(after(place.starts('jwm').at(-1).args, '-f'), path.join(place.imageFolder, 'jwmrc'));
  });

  test('nothing runs as root or as somebody else, and no dbus', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();
    await place.looks();

    assert.deepEqual(place.marks('sudo'), []);
    for (const name of ['su', 'runuser', 'dbus-launch', 'dbus-daemon', 'dbus-run-session', 'dbus-uuidgen']) assert.deepEqual(place.starts(name), [], name);
  });

  for (const name of ['websockify', 'jwm']) {
    test(`${name} ends: it is started again, and the other two stay`, async (t) => {
      const place = await makeDesktopPlace(t);
      place.desktop();
      const { [name]: ended, ...others } = await place.up();

      await place.end(ended);

      const { [name]: again, ...stayed } = await place.up([ended]);
      assert.notEqual(again, ended);
      assert.deepEqual(stayed, others);
    });

    test(`${name} fails several times: it is tried until it runs, and the server stays`, async (t) => {
      const place = await makeDesktopPlace(t);
      place.does(name, `echo tried >> ${place.mark('tries')}; [ $(wc -l < ${place.mark('tries')}) -gt 4 ] || exit 1`);
      place.desktop();

      await waitFor(() => place.marks('tries').length >= 5, 'the fifth try');
      await place.up();

      assert.equal(place.marks('tries').length, 5);
      assert.equal(place.starts(SERVER).length, 1);
    });
  }

  test('its log is for this user only, also one that was open to others', async (t) => {
    for (const old of [null, 'from an earlier start\n']) {
      const place = await makeDesktopPlace(t);
      const log = path.join(place.state, 'desktop.log');
      if (old) {
        place.write(log, old);
        fs.chmodSync(log, 0o644);
      }
      place.desktop();
      await place.up();
      assert.equal(modeOf(log), '600', old ? 'one that was there' : 'a new one');
    }
  });

  test('the server ends: all three start again', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    const before = await place.up();

    await place.end(before[SERVER]);

    await place.up(Object.values(before)); // exactly one of each, and none of the old ones
  });
});

describe('desktop.sh: the way to the screen does not run', { concurrency: 3 }, () => {
  /** For a program that ends at once. Each try writes whether there was a note when it began. */
  const fails = (place, tries, from = Infinity) => `
if [ -e '${path.join(place.state, 'notes/desktop')}' ]; then echo note >> ${place.mark(tries)}; else echo none >> ${place.mark(tries)}; fi
${from === Infinity ? '' : `[ $(wc -l < ${place.mark(tries)}) -ge ${from} ] || `}{ echo "somebody else is here already" >&2; exit 1; }`;
  /** How long the script wanted to wait between one start of this program and the next, in seconds. */
  const pauses = (place, name) => {
    const sums = [];
    for (const [each, , words] of place.marks('starts').map((line) => line.split('\t'))) {
      if (each === name) sums.push(0);
      else if (each === 'sleep' && sums.length > 0) sums[sums.length - 1] += parseInt(words, 10);
    }
    return sums.slice(0, -1); // the last one is not over
  };

  for (const name of ['websockify', 'jwm']) {
    test(`${name} ends three times in a row: a note says so until it runs again, and then the count begins anew`, async (t) => {
      const place = await makeDesktopPlace(t);
      place.desktop();
      const { [name]: first, ...others } = await place.up();

      place.does(name, fails(place, 'tries'));
      await place.end(first); // the first time
      await waitFor(() => place.notes().desktop, 'the note');
      assert.deepEqual(place.marks('tries').slice(0, 2), ['none', 'none'], 'no note after one and after two ends');
      assert.equal(place.notes().desktop.state, 'failed');
      assert.match(place.notes().desktop.text, new RegExp(name));
      assert.match(place.notes().desktop.text, /somebody else is here already/);

      place.does(name, null);
      const { [name]: second, ...stayed } = await place.up([first]);
      await waitFor(() => !place.notes().desktop, 'the note to go');
      assert.deepEqual(stayed, others);

      place.does(name, fails(place, 'later tries', 2));
      await place.end(second);
      await waitFor(() => place.marks('later tries').length === 2, 'the second try, which runs');
      await place.up([second]);
      await place.looks();
      assert.deepEqual([place.marks('later tries'), place.notes()], [['none', 'none'], {}], 'no note after two ends');
    });
  }

  test('both fail: the note stays until both run', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    const before = await place.up();
    for (const name of ['websockify', 'jwm']) {
      place.does(name, fails(place, name));
      await place.end(before[name]);
    }
    await waitFor(() => ['websockify', 'jwm'].every((name) => place.marks(name).length >= 3) && place.notes().desktop, 'both to fail three times, and a note');

    place.does('websockify', null);
    await waitFor(async () => (await place.running()).websockify.length === 1, 'websockify to run');
    await place.looks(4);
    assert.equal((await place.running()).websockify.length, 1, 'it still runs');
    assert.equal(place.states().desktop, 'failed');
    assert.match(place.notes().desktop.text, /jwm/);

    place.does('jwm', null);
    await place.up();
    await waitFor(() => !place.notes().desktop, 'the note to go');
  });

  test('websockify never runs: the pauses grow up to 5 minutes, the rest goes on, and an input is still noted', async (t) => {
    const place = await makeDesktopPlace(t);
    place.minuteIs(0.05);
    place.does('websockify', 'echo "somebody else is here already" >&2; exit 1');
    place.desktop();
    const others = async () => {
      const { [SERVER]: server, jwm } = await place.running();
      return server.length === 1 && jwm.length === 1 && [server[0], jwm[0]];
    };
    const before = await waitFor(others, 'the server and jwm to run');
    const tried = () => pauses(place, 'websockify');

    // Two of them: it is still tried when the longest pause is reached.
    await waitFor(() => tried().filter((each) => each >= 240).length >= 2, () => `two pauses of about 5 minutes, after these: ${tried()}`);

    const all = tried();
    assert.ok(all[0] <= 30, `the second try comes soon: ${all}`);
    // They grow as desktop.sh says: from the third end on, from one look of 10 seconds more to the 30 of 5
    // minutes. The program writes its start down itself, a moment after the script began it. On a busy computer
    // the wait of that look can be written first: then it counts for the pause before, and not for the one after.
    // So each pause can be one look off, and no more: what is late at its beginning is missing there, and what
    // is late at its end is added.
    const promised = (i) => [10, 10, 20, 40, 80, 160][i] ?? 300;
    assert.ok(all.every((each, i) => Math.abs(each - promised(i)) <= 10), `they grow, each at most one look off: ${all}`);
    assert.ok(all.every((each) => each <= 320), `none is longer than 5 minutes: ${all}`);
    assert.ok(Math.max(...pauses(place, 'xprintidle')) <= 20, `it still looks about every 10 seconds: ${pauses(place, 'xprintidle')}`);
    assert.deepEqual(await others(), before);
    assert.equal(place.starts(SERVER).length, 1);

    const moment = Date.now();
    place.inputAt(moment);
    await place.looks(3); // what came before the last of them is written down
    assertMoment(place, moment, 'the input');
  });
});

describe('desktop.sh: when somebody was at the desktop', { concurrency: 3 }, () => {
  test('a server that is slow to start is no input, and an input after it is noted at its moment', async (t) => {
    const place = await makeDesktopPlace(t);
    place.does('server', 'export SLOW=8');
    place.desktop();
    const before = await place.up();
    await place.looks();
    assert.equal(place.seenInput(), null, 'after the start');

    const old = oldInput(place);
    await place.end(before[SERVER]);
    await place.up(Object.values(before));
    await place.looks();
    assert.equal(place.seenInput(), old, 'after the new start of the server');

    await place.hasRun(6);
    const moment = Date.now();
    place.inputAt(moment);
    await waitFor(() => place.seenInput() > old, 'the input');
    assertMoment(place, moment, 'the input');
  });

  test('an answer of xprintidle that comes 4 seconds after it looked is no input', async (t) => {
    const place = await makeDesktopPlace(t);
    const old = oldInput(place);
    place.desktop();
    await place.up();
    await place.hasRun(5);

    // One that was ended before it answered does not count: the next one is slow again.
    const slow = place.mark('was slow');
    place.does('answer', `if [ ! -e ${slow} ]; then ${place.SLEEP} 4; : > ${slow}; fi`);
    await waitFor(() => fs.existsSync(place.at('said/was slow')), 'the slow answer');
    await place.looks();

    assert.equal(place.seenInput(), old);
  });

  test('an input keeps its moment when the answer that tells it comes 4 seconds after xprintidle looked', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();
    await place.hasRun(6);

    // Slow are only answers that tell the input, and every second one: three that are ended because the
    // computer is busy would be a new start.
    const [told, slow] = [place.mark('told'), place.mark('was slow')];
    place.does('answer', `if [ "$last" != "$began" ]; then
  echo told >> ${told}
  if [ $(($(wc -l < ${told}) % 2)) = 1 ] && [ ! -e ${slow} ]; then ${place.SLEEP} 4; : > ${slow}; fi
fi`);
    const moment = Date.now();
    place.inputAt(moment);
    await waitFor(() => fs.existsSync(place.at('said/was slow')), 'the slow answer');
    await place.looks(); // the time never goes back, so a wrong one would still be there

    assertMoment(place, moment, 'the input');
  });

  test('an input gives desktop-input its moment, which stays while nothing more comes', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();
    await place.hasRun(8);
    const moment = place.began() + 5000;

    place.inputAt(moment);
    await waitFor(() => place.seenInput() !== null, 'the file desktop-input');
    assertMoment(place, moment, 'at the first look');

    await place.looks(10);
    assertMoment(place, moment, 'ten looks later');
  });

  test('a later input moves the time on', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();
    await place.hasRun(5);
    place.inputAt(Date.now());
    await waitFor(() => place.seenInput() !== null, 'the file desktop-input');
    const first = place.seenInput();
    await waitFor(() => Date.now() > first + 6000, 'some time without an input');

    const moment = Date.now();
    place.inputAt(moment);

    await waitFor(() => place.seenInput() > first + 3000, 'the later time');
    assertMoment(place, moment, 'the later input');
  });

  test('a start is no input: nothing is written until somebody touches it', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();
    await place.hasRun(6);
    await place.looks(3);
    assert.equal(place.seenInput(), null);

    place.inputAt(Date.now());
    await waitFor(() => place.seenInput() !== null, 'the file after an input');
  });

  test('an old file stays as it is through a start and a new start of the server, until somebody touches it', async (t) => {
    const place = await makeDesktopPlace(t);
    const old = oldInput(place);
    place.desktop();
    const before = await place.up();
    await place.looks();
    assert.equal(place.seenInput(), old, 'after the start');

    await place.end(before[SERVER]);
    await place.up(Object.values(before));
    await place.hasRun(5);
    await place.looks();
    assert.equal(place.seenInput(), old, 'after the new start of the server');

    place.inputAt(Date.now());
    await waitFor(() => place.seenInput() > old, 'the new time');
  });

  test('the file never goes back in time', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    await place.up();
    await place.hasRun(9);
    const later = new Date(place.began() + 9000);
    fs.writeFileSync(place.input, '');
    fs.utimesSync(place.input, later, later);
    const before = place.seenInput();

    place.inputAt(place.began() + 4000);
    await place.looks(4);
    assert.equal(place.seenInput(), before);

    await waitFor(() => Date.now() > before + 4000, 'some time to pass');
    place.inputAt(Date.now());
    await waitFor(() => place.seenInput() > before, 'an input after it to count');
  });
});

describe('desktop.sh: a desktop that does not answer', { concurrency: 3 }, () => {
  for (const [what, how] of [
    ['fails', () => 'echo "cannot look" >&2; exit 1'],
    ['never answers', (place) => place.timeIsUp()],
    ['ends without an answer', () => 'exit 0'],
  ]) {
    test(`xprintidle ${what} three times: all three programs start again, and that is no input`, async (t) => {
      const place = await makeDesktopPlace(t);
      const old = oldInput(place);
      place.desktop();
      const before = await place.up();
      const asked = place.marks('asked').length;

      place.does('xprintidle', `if [ "$server" = ${before[SERVER]} ]; then\n${how(place)}\nfi`);
      await place.up(Object.values(before));

      assert.ok(place.marks('asked').length - asked >= 3, 'not before the third time');
      assert.equal(place.seenInput(), old);
    });
  }

  test('two failures and then an answer, again and again: the server stays', async (t) => {
    const place = await makeDesktopPlace(t);
    place.desktop();
    const before = await place.up();

    place.does('xprintidle', `echo look >> ${place.mark('counted')}; [ $(($(wc -l < ${place.mark('counted')}) % 3)) -eq 0 ] || exit 1`);
    await place.looks(4);

    assert.deepEqual(await place.up(), before);
  });

  test('a server that does not listen when it is told to end is ended all the same', async (t) => {
    const place = await makeDesktopPlace(t);
    place.does('server', 'export STUBBORN=1');
    place.desktop();
    const before = await place.up();

    place.does('xprintidle', `[ "$server" != ${before[SERVER]} ] || exit 1`);

    await place.up(Object.values(before));
  });
});

describe('desktop.sh: a server that cannot start', { concurrency: 3 }, () => {
  const TAKEN = 'echo "the first line"; echo "there is no room for display 1" >&2; exit 1';

  test('it is tried again and again, with longer and longer pauses up to 5 minutes, and the note says why', async (t) => {
    const place = await makeDesktopPlace(t);
    place.does('server', TAKEN);
    /** How long it should have waited between one try and the next, in seconds. */
    const pauses = () => {
      const sums = [];
      for (const [name, , words] of place.marks('starts').map((line) => line.split('\t'))) {
        if (name === SERVER) sums.push(0);
        else if (name === 'sleep' && sums.length > 0) sums[sums.length - 1] += parseInt(words, 10);
      }
      return sums.slice(0, -1); // the last one is not over
    };
    place.desktop();

    await waitFor(() => pauses().some((each) => each >= 240), () => `a pause of about 5 minutes, after these: ${pauses()}`);

    const all = pauses();
    assert.ok(all.length >= 4, `several tries before it: ${all}`);
    assert.ok(all[0] <= 30, `the second try comes soon: ${all}`);
    assert.ok(all.every((each, i) => i === 0 || each >= all[i - 1]), `none is shorter than the one before: ${all}`);
    assert.ok(all.every((each) => each <= 310), `none is longer than 5 minutes: ${all}`);
    const { desktop: note } = place.notes();
    assert.equal(note?.state, 'failed');
    assert.match(note.text, /there is no room for display 1/);
  });

  // Issue 56, part 2: the note leaves out a very long line of the log, as the notes of start.sh do.
  test('a line of more than 1000 characters in its log is left out of the note, and the others stay', async (t) => {
    const place = await makeDesktopPlace(t);
    place.does('server', `echo "before"; echo ${'x'.repeat(1001)} >&2; echo "${'y'.repeat(1000)}"; echo "there is no room for display 1" >&2; exit 1`);
    place.desktop();

    await waitFor(() => place.notes().desktop?.text.includes('there is no room for display 1'), 'the note that the server does not start');

    const lines = place.notes().desktop.text.split('\n');
    assert.ok(lines.every((each) => each.length <= 1000), `no line longer than 1000 characters: ${lines.map((each) => each.length)}`);
    assert.ok(!lines.some((each) => each.includes('xxxxxxxxxx')), 'nothing of the long line');
    const at = lines.lastIndexOf('y'.repeat(1000));
    assert.ok(at >= 2, 'a line of 1000 characters stays');
    assert.equal(lines[at - 2], 'before');
    assert.match(lines[at - 1], /^(?!.*xx).{1,200}$/, 'a word in the place of the line that is too long');
    assert.equal(lines[at + 1], 'there is no room for display 1');
  });

  test('when it can start later, it does, and the note goes away', async (t) => {
    const place = await makeDesktopPlace(t);
    place.does('server', TAKEN);
    place.desktop();
    await waitFor(() => place.states().desktop === 'failed' && place.starts(SERVER).length >= 3, 'the third try, with a note');

    place.does('server', null);

    await place.up();
    await waitFor(() => !place.notes().desktop, 'the note to go');
  });

  test('while there is no server, desktop-input is not changed', async (t) => {
    const place = await makeDesktopPlace(t);
    const old = oldInput(place);
    place.desktop();
    const before = await place.up();
    place.does('server', TAKEN);
    const tries = place.starts(SERVER).length;

    await place.end(before[SERVER]);
    await waitFor(() => place.starts(SERVER).length >= tries + 3, 'three tries');

    assert.equal(place.states().desktop, 'failed');
    assert.equal(place.seenInput(), old);
  });
});
