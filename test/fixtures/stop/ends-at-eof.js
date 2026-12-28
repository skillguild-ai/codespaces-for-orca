// node ends-at-eof.js <pid>: once its input ends with no line "done", it kills <pid> (SIGKILL), and ends; with "done"
// it ends and kills nothing, as guard.js of fixtures/run does. The test that starts it, detached so that a kill of
// the test's process group leaves it, holds the only writer of that input: the input ends when the test ends it, or
// when the test process is gone, also killed hard. For a process that a test stopped (SIGSTOP), which can end
// nothing by itself.
const pid = Number(process.argv[2]);
let said = '';
const ends = () => {
  if (!said.includes('done\n')) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {} // gone already
  }
  process.exit(0);
};
process.stdin.setEncoding('utf8');
process.stdin.on('data', (text) => {
  said += text;
  if (said.includes('done\n')) process.exit(0);
});
process.stdin.on('end', ends);
process.stdin.on('error', ends);
