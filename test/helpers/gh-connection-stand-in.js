// A stand-in for `gh`, for the connection script: it answers the question for the state of a
// Codespace, and is the connection itself. It works on a folder that the test shares with it:
// `behaviour.json` says what to do, `calls.jsonl` gets a line for each call and what became of
// it, and with "hold" it waits for the file `release`.
// node gh-connection-stand-in.js <folder> <the arguments of gh>
import fs from 'node:fs';
import path from 'node:path';

const [folder, ...argv] = process.argv.slice(2);
const at = (name) => path.join(folder, name);
const log = (line) =>
  fs.appendFileSync(at('calls.jsonl'), `${JSON.stringify({ ...line, pid: process.pid, at: Date.now() })}\n`);
const behaviour = JSON.parse(fs.readFileSync(at('behaviour.json'), 'utf8'));

const kind = argv[0] === 'api' ? 'api' : argv[0] === 'codespace' && argv[1] === 'ssh' ? 'ssh' : 'other';

if (behaviour.ignoresSignals) {
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, () => log({ event: 'signal', signal }));
}
process.on('SIGUSR1', () => log({ event: 'survived' }));
// Not one that a test forgot may stay on the computer.
setTimeout(() => process.exit(99), 120_000).unref();
const stayForever = () => setInterval(() => {}, 1_000);

// Only names that matter here, and never a real token.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => /^(GH_|GITHUB_|VSCS_|DEBUG$|CLICOLOR|HOME$|PATH$)/.test(name) && !/TOKEN/.test(name)),
);
log({ event: 'call', kind, argv, env });

if (kind === 'api') {
  const answer = () => {
    if (behaviour.apiError) process.stderr.write(behaviour.apiError);
    process.stdout.write(behaviour.state === null ? '' : `${behaviour.state}\n`, () => {
      if (behaviour.api === 'answer and stay') stayForever();
      else process.exit(behaviour.apiExit);
    });
  };
  if (behaviour.api === 'hang') stayForever();
  else if (behaviour.api === 'hold') {
    const look = setInterval(() => {
      if (!fs.existsSync(at('release'))) return;
      clearInterval(look);
      answer();
    }, 20);
  } else answer();
} else if (kind === 'ssh') {
  process.stdout.on('error', () => {}); // the other side is gone
  process.stdin.on('error', () => {});
  if (behaviour.connection === 'says') {
    // Says what is in `says.bin`, then ends by itself, although its input is still open.
    process.stdin.resume();
    process.stdout.write(fs.readFileSync(at('says.bin')), () => process.exit(behaviour.sshExit));
  } else {
    process.stdin.on('data', (piece) => {
      if (!process.stdout.write(piece)) {
        process.stdin.pause();
        process.stdout.once('drain', () => process.stdin.resume());
      }
    });
    process.stdin.on('end', () => {
      log({ event: 'input closed' });
      if (behaviour.connection === 'stays') return; // it does not care that nobody is there
      setTimeout(() => {
        process.stdout.write('last words', () => {
          log({ event: 'finished' });
          process.exit(0);
        });
      }, 200);
    });
    if (behaviour.connection === 'stays') stayForever();
  }
} else {
  process.stderr.write(`gh stand-in: nobody expected gh ${argv.join(' ')}\n`);
  process.exitCode = 98;
}
