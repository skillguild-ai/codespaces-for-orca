// node ends-at-eof.js <pid>: once its input ends, it kills <pid> (SIGKILL), and ends. The test that starts it
// holds the only writer of that input, so the input ends when the test ends its input, or when the test process
// is gone, also killed hard. For a process that a test stopped (SIGSTOP), which can end nothing by itself.
const pid = Number(process.argv[2]);
process.stdin.resume();
process.stdin.on('end', () => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {} // gone already
  process.exit(0);
});
