// The forwarded ports of a Codespace are private, always. One that is found open is set back. Nothing
// here opens a port. `gh` starts a Codespace that is off, or going off, when it asks for its ports. So it
// asks only right after GitHub said "Available", each time anew, and under the lock of the orders
// (core/power.js): a stop of ours waits for its end.
const LOCK_WAIT_MS = 10_000;
// That stop waits 120 seconds. Each call of gh here has 10 seconds for the state and 20 for its work, so
// all is over after 100: the last change begins after 40 at the latest, and the second list comes after it.
const STATE_LIMIT_MS = 10_000;
const LAST_CHANGE_MS = 40_000;

export async function closePorts(core, name) {
  const codespace = await core.gh.codespace(name);
  await core.records.mustRead(codespace);
  const notLooked = answer(codespace, 'not-looked', 'The ports were not looked at: the Codespace is not on, or a stop or a start is under way.');
  try {
    return await core.orders.hold(String(codespace.id), LOCK_WAIT_MS, async () => {
      const begun = core.now();
      if (!isOn(await core.records.mustRead(codespace)) || !(await isAvailable(core.gh, name))) return notLooked;
      return closeOpenOnes(core, codespace, begun);
    });
  } catch (error) {
    if (error.code === 'record-busy') return notLooked;
    if (GONE.includes(error.code)) throw error;
    return notKnown(codespace, error);
  }
}

// For each Codespace that is on, once after each start, connection and look there: `done` has the keys of those
// before. `on` has the ids of all that are on.
export async function checkPorts(core, { done = [] } = {}) {
  const on = new Set();
  const looks = (await core.records.ids()).map(async (id) => {
    const { record } = await core.records.read(id);
    if (!isOn(record)) return null;
    on.add(record.id);
    const key = [id, record.on?.since, record.connected?.at, record.lastLook?.at].join(' ');
    if (done.includes(key)) return null;
    const host = await core.connection.host(id).catch(() => null);
    try {
      return { key, host: host ?? record.name, ...(await closePorts(core, record.name)) };
    } catch (error) {
      if (!GONE.includes(error.code)) return { key, host: host ?? record.name, ...notKnown(record, error) };
      on.delete(record.id); // deleted meanwhile
      return null;
    }
  });
  return { looks: (await Promise.all(looks)).filter(Boolean), on: [...on] };
}

const GONE = ['not-found', 'not-made-here', 'record-unreadable'];
// Only the state tells that the time was over.
const reasonOf = ({ code, what, state, message }) => (code === 'gh-timed-out' ? `${what} ${state}` : (what ?? message));
const isOn = (record) => record?.power === 'on' && !record.order;

const answer = ({ id, name }, status, text, { closed = [], open = [] } = {}) => ({ id, name, status, closed, open, text });
const notKnown = (codespace, error) => answer(codespace, 'not-known', `Whether its ports are private is not known. ${reasonOf(error)}`);

const isAvailable = async (gh, name) => (await gh.codespace(name, STATE_LIMIT_MS)).state === 'Available';

async function closeOpenOnes({ gh, now }, codespace, begun) {
  const { name } = codespace;
  const found = await openPorts(gh, name);
  if (found.length === 0) return answer(codespace, 'private', 'Its ports are private.');

  const problems = [];
  const late = [];
  let isOff = false;
  // Once it is off, nothing is asked any more.
  async function whileOn(work) {
    if (isOff) return null;
    isOff = !(await isAvailable(gh, name).catch((error) => {
      if (error.code === 'not-found') return false;
      throw error;
    }));
    return isOff ? null : work();
  }

  // gh says success also when its time was over and nothing is known. So only the second list counts.
  for (const { port } of found) {
    if (now() - begun > LAST_CHANGE_MS) late.push(port);
    else await whileOn(() => gh.makePortPrivate(name, port)).catch((error) => problems.push(reasonOf(error)));
  }
  const second = await whileOn(() => openPorts(gh, name)).catch((error) => {
    problems.push(reasonOf(error));
    return null;
  });
  const open = second ?? found;
  const closed = found.filter(({ port }) => !open.some((one) => one.port === port));
  const setBack = closed.length > 0 ? `${named(closed)}. Set back to private, and checked.` : '';
  if (open.length === 0) return answer(codespace, 'set-back', setBack, { closed });
  const untried = late.filter((port) => open.some((one) => one.port === port));
  if (untried.length > 0) problems.push(`There was no time left to try port ${untried.join(', ')}.`);
  const help = isOff ? 'The Codespace is not on any more.' : 'Stop the Codespace, in the panel "Codespaces" in Orca or on GitHub: that shuts the port.';
  const text = `${named(open)}. It could not be made sure that this is private again. ${help}`;
  return answer(codespace, 'open', [text, setBack, ...new Set(problems)].filter(Boolean).join(' '), { closed, open });
}

const openPorts = async (gh, name) =>
  (await gh.ports(name)).filter(({ visibility }) => visibility !== 'private').map(({ sourcePort, visibility }) => ({ port: sourcePort, was: visibility }));

const TO = { public: 'everyone', org: 'the organization' };
const named = (ports) => ports.map(({ port, was }) => `Port ${port} was open to ${TO[was] ?? 'others'}`).join(', ');
