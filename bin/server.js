// The tool server: a bot's chat starts it through ~/.codespaces-for-orca/bin/tools.sh and speaks MCP with
// it over standard input and output. It ends when the input ends and its work is done.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createCore } from '../core/index.js';
import { serveMcp } from '../core/mcp.js';
import { launcherWorks, SERVER, toolCommands } from '../core/tool-launcher.js';
import { instructions, openTools, tokenText } from '../core/tools.js';

// The launcher needs it to run Orca's program as Node. The commands that are started here must not get it.
delete process.env.ELECTRON_RUN_AS_NODE;
// The chat can go away while something is under way. That goes on, though nobody reads the answer.
process.stdout.on('error', () => {});

const dir = join(homedir(), '.codespaces-for-orca');
const commands = toolCommands({ dir, bot: '<bot>' });
if (!(await launcherWorks(dir))) commands.add = 'they open Settings in the panel Codespaces and choose Give the tools there';

const { version } = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'));
const core = createCore();
await serveMcp({
  input: process.stdin,
  output: process.stdout,
  server: { name: SERVER, version },
  instructions: instructions(commands),
  tools: openTools(core),
  tokenText: () => tokenText(core),
});
