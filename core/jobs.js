// Work that can take longer than an agent waits for a tool. A call gets the outcome when it is there in
// time. Else the work goes on, and the next call with the same key joins it, or gets what came of it.
const ANSWER_MS = 45_000; // Codex waits 60 seconds for a tool (design.md, "The tool server")
const UNHEARD_MS = 60_000; // what came of it is old then, and the same call looks anew

// `isKept(key)` says whose outcome waits for as long as the server runs.
export function openJobs({ answerMs = ANSWER_MS, unheardMs = UNHEARD_MS, isKept }) {
  const jobs = new Map();

  function begin(key, work) {
    const job = { since: Date.now() };
    job.outcome = work();
    const done = () => {
      if (isKept(key)) return;
      job.timer = setTimeout(() => jobs.get(key) === job && jobs.delete(key), unheardMs);
      job.timer.unref();
    };
    job.outcome.then(done, done);
    jobs.set(key, job);
    return job;
  }

  // Gives { outcome }, or { seconds } when the work is not done yet.
  return async function run(key, work) {
    const job = jobs.get(key) ?? begin(key, work);
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, answerMs, null);
    });
    const outcome = await Promise.race([job.outcome.then((value) => ({ value })), late]).finally(() => clearTimeout(timer));
    if (!outcome) return { seconds: Math.round((Date.now() - job.since) / 1000) };
    clearTimeout(job.timer);
    if (jobs.get(key) === job) jobs.delete(key);
    return { outcome: outcome.value };
  };
}
