// A child that stays until its input ends, and never before.
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
