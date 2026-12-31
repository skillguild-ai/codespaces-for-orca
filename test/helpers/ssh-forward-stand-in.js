// Plays `ssh` with `-L <socket>:127.0.0.1:6080` and a command on the other side that reads its input to
// the end: it listens on the socket and passes each connection on to a small web server of the test. As the
// real one, it hears the end of its input only once it is connected, then waits for the connections that are
// still open, and leaves its socket file behind when it is killed.
// node ssh-forward-stand-in.js <folder of the small GitHub> <arguments of ssh...>
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { filesIn, sleepSync } from './github-files.js';

const [folder, ...argv] = process.argv.slice(2);
const files = filesIn(folder);
const host = argv.at(-2);
// `web` has the port that stands for 6080 there. `connectingMs` is the time until it is connected; null: never.
// `leavingMs` is the time that it takes to leave once its input ended.
const { web, connectingMs = 0, leavingMs = 0, says } = JSON.parse(fs.readFileSync(path.join(folder, 'forward.json'), 'utf8'))[host] ?? {};
// "look", as the other stand-in for ssh writes it, so that it stands in one order with the calls of gh.
files.log({ event: 'look', pid: process.pid, argv, at: files.now().getTime() });

const end = (code, text) => {
  fs.writeSync(2, `${text}\n`);
  process.exit(code);
};
// Of a list each piece is written by itself, and arrives before the next one.
const pieces = [says ?? []].flat();
for (const piece of pieces.slice(0, -1)) {
  fs.writeSync(2, piece);
  sleepSync(200);
}
if (pieces.length > 0) end(255, pieces.at(-1));
const [, socket] = /^(\/.*):127\.0\.0\.1:6080$/.exec(argv[argv.indexOf('-L') + 1]) ?? [];
if (!web || !socket) end(255, 'ssh stand-in: no such host, or no such forward');

function connected() {
  if (argv.includes('StreamLocalBindUnlink=yes')) fs.rmSync(socket, { force: true });
  let open = 0;
  let isOver = false;
  const leaveWhenDone = () => {
    if (isOver && open === 0) setTimeout(() => process.exit(0), leavingMs); // the file stays
  };
  const server = net.createServer({ allowHalfOpen: true }, (near) => {
    if (isOver) return void near.destroy();
    open += 1;
    const far = net.connect({ host: '127.0.0.1', port: web, allowHalfOpen: true });
    near.pipe(far).pipe(near);
    near.on('error', () => far.destroy());
    far.on('error', () => near.destroy());
    far.on('close', () => near.destroySoon());
    near.on('close', () => {
      far.destroySoon();
      open -= 1;
      leaveWhenDone();
    });
  });
  server.on('error', (error) => end(255, `ssh stand-in: cannot listen on the socket: ${error.code}`));
  server.listen(socket, () => files.mark(`ssh-listens-${process.pid}`));
  process.stdin.resume().on('end', () => {
    isOver = true;
    files.mark('ssh-leaves');
    leaveWhenDone();
  });
}
if (connectingMs === null) setInterval(() => {}, 1_000_000);
else setTimeout(connected, connectingMs);
