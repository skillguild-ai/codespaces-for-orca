// The place from which a bot starts the tool server. Orca keeps each version of a plugin in a folder of its
// own, and an Orca that was installed the usual way needs no Node beside it. So the command that a bot
// gets names a small script that stays, and the script names this version and Orca's own program.
import { access, constants, mkdir, readFile, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCommand } from './command.js';
import { PluginError } from './errors.js';
import { writeWhole } from './person-file.js';
import { takeLock } from './store.js';

const FOLDER = 'bin';
const NAME = 'tools.sh';
const LOCK_WAIT_MS = 10_000;
const TRY_MS = 5_000;
const OWN_SERVER = fileURLToPath(new URL('../bin/server.js', import.meta.url));
// Orca's Electron, from the folder of its resources: on a Mac, where Orca runs a worker on the helper too, and on Linux.
const ORCA_PROGRAMS = ['../Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper', '../MacOS/Orca', '../orca-ide'];
export const SERVER = 'codespaces';

// Orca splits the command itself, after the person's shell did: a path with a space needs quotes for both.
const forOrca = (path) => (/^[\w@+=:,./-]+$/.test(path) ? path : `"${path.replace(/["\\$`]/g, '\\$&')}"`);
const quoted = (word) => `'${word.replaceAll("'", "'\\''")}'`;

const removeFrom = (bot) => `orca bot tools rm ${SERVER} --bot ${quoted(bot)}`;

const scriptOf = (program, server) => `#!/bin/sh
# The plugin Codespaces for Orca writes this at each start, and when what it names is gone. It starts the plugin's tools for a bot.
program=${quoted(program)}
server=${quoted(server)}
if [ ! -x "$program" ] || [ ! -f "$server" ]; then
  echo ${quoted(`The plugin Codespaces for Orca is no longer installed, or Orca was moved. Start Orca with the plugin switched on, or take the tools from the bot: ${removeFrom('<bot>')}`)} >&2
  exit 1
fi
# Orca's program is Electron. With this it is a plain Node.
ELECTRON_RUN_AS_NODE=1
export ELECTRON_RUN_AS_NODE
exec "$program" "$server"
`;

// Whether the launcher can be started, and what it names is there too: the same two questions that it asks itself.
export async function launcherWorks(dir) {
  const text = await readFile(launcherIn(dir), 'utf8').catch(() => '');
  const [program, server] = ['program', 'server'].map((name) => new RegExp(`^${name}='([^]*?)'$`, 'm').exec(text)?.[1].replaceAll("'\\''", "'"));
  return Boolean(program && server) && (await isFile(launcherIn(dir))) && (await isFile(program)) && isFile(server, constants.R_OK);
}
const isFile = (path, rights = constants.X_OK) => access(path, rights).then(() => stat(path)).then((it) => it.isFile(), () => false);

// Writes a launcher for this copy of the plugin when there is none that works, or `anew` in any case. One of
// another copy that works stays, so that two copies do not take it from each other.
export async function keepLauncher(dir, { anew = false } = {}) {
  if (!anew && (await launcherWorks(dir))) return;
  const program = await findProgram();
  await writeLauncher({ dir, program, server: OWN_SERVER, isWanted: async () => anew || !(await launcherWorks(dir)) });
}

// Who asks while a search goes on gets the answer of that one.
let search;
const findProgram = () => (search ??= searchProgram().finally(() => (search = undefined)));

// Orca can run the worker with its own build of Bun, which starts no other script. So another program is needed then.
async function searchProgram() {
  const isInBun = Boolean(process.versions.bun);
  if (!(await isFile(OWN_SERVER, constants.R_OK)) || !(isInBun || (await isFile(process.execPath)))) {
    throw noProgram('The plugin or Orca was moved or removed while it ran, so the tools for bots cannot start from here.', 'Restart Orca, then try again.');
  }
  if (!isInBun) return process.execPath;
  const { ORCA_APP_RESOURCES_PATH: resources, PATH = '' } = process.env;
  const programs = [
    ...(resources ? ORCA_PROGRAMS.map((name) => join(resources, name)) : []),
    ...PATH.split(delimiter).filter(isAbsolute).map((folder) => join(folder, 'node')),
  ];
  for (const program of new Set(programs)) if ((await isFile(program)) && (await runsServer(program))) return program;
  throw noProgram(
    'No program was found on this computer that can run the tools for bots.',
    'Install Node.js 24 or newer, for example from nodejs.org. Then restart Orca and try again.',
  );
}
const noProgram = (what, next) => new PluginError('no-tool-program', { what, state: 'Nothing was changed.', next });

// Only an answer of the server itself counts. It ends by itself when its input ends.
async function runsServer(program) {
  const input = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`;
  try {
    const { stdout } = await runCommand(program, [OWN_SERVER], { timeoutMs: TRY_MS, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, input });
    return JSON.parse(stdout).result.serverInfo.name === SERVER;
  } catch {
    return false;
  }
}

// `program` runs the script `server`. Gives the path of the launcher. `isWanted` is asked when nobody else can write it.
export async function writeLauncher({ dir, program, server, isWanted = async () => true }) {
  const path = launcherIn(dir);
  const wanted = scriptOf(program, server);
  let lock;
  try {
    // A folder of its own, and a lock: writeWhole clears up what a crash left beside the file.
    await mkdir(join(dir, FOLDER), { recursive: true, mode: 0o700 });
    lock = await takeLock(join(dir, 'tools.lock'), LOCK_WAIT_MS);
    if (!lock) throw new Error('another copy of the plugin is writing it');
    const isThere = (await isFile(path)) && (await readFile(path, 'utf8').catch(() => null)) === wanted;
    if (!isThere && (await isWanted())) await writeWhole(path, wanted, 0o700);
  } catch (error) {
    // Only the code: the words of the error can name a temporary file, another one each time.
    throw new PluginError('tool-script-failed', {
      what: `The file ${path}, which starts the tools for bots, could not be written (${error.code ?? error.message}).`,
      state: 'It is as it was before.',
      next: 'Check that its folder belongs to you and can be written, and that the disk is not full. Then try again.',
    });
  } finally {
    lock?.close();
  }
  return path;
}

export const launcherIn = (dir) => join(dir, FOLDER, NAME);
// The command that Orca keeps for the bot. Orca fills in no $HOME, so the path is whole.
export const toolSource = (dir) => forOrca(launcherIn(dir));

// What the person or an agent runs.
export const toolCommands = ({ dir, bot }) => ({
  add: `orca bot tools add ${quoted(toolSource(dir))} --bot ${quoted(bot)} --name ${SERVER}`,
  remove: removeFrom(bot),
});
