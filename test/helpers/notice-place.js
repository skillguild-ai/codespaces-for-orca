// What the tests of noticing a connection share: Codespaces of the plugin with a record, a block in
// the SSH configuration and Orca's own server, of which nobody has taken note yet.
import fs from 'node:fs';
import path from 'node:path';
import { elsewhere, makeWorld, RANGER } from './world.js';

// As GitHub writes it, and so it stands in the record.
const ALL = [[7, 'cs-one', 'Octo-Person/Hello-World.js'], [9, 'cs-two', 'octo-org/Second'], [11, 'cs-three', 'octo-person/third']];

/** The SSH host in Orca. Its two words about the connection prove nothing: they stay when the Codespace is off. */
export const sshHost = (host, more = {}) => ({ id: `t-${host}`, kind: 'ssh', name: host, connected: true, connectionStatus: 'connected', ...more });
/** Orca's own server on the Codespace; without a deployment, one that the person paired by hand. */
export const server = (host, more = {}) => ({ id: `env-${host}`, name: host, orcadDeployment: { sshTargetId: `t-${host}` }, ...more });

/** `place.all` are `count` Codespaces, each { id, name, host, repository, path, environment, file }. No change on GitHub is allowed. */
export async function makeNoticePlace(t, count = 1) {
  const codespaces = ALL.slice(0, count).map(([number, , repository]) => elsewhere(number, { repository }));
  const world = await makeWorld(t, { codespaces, allows: [] });
  const all = codespaces.map(({ id, name }, i) => {
    const [, host, repository] = ALL[i];
    return {
      id, name, host, repository, path: `/workspaces/${repository.split('/')[1]}`, environment: `env-${host}`,
      file: path.join(world.recordsDir, `${id}.json`),
    };
  });
  for (const { id, name, host, repository } of all) {
    await world.records.change(id, () => ({
      id, name, displayName: `shown as ${host}`, repository, power: 'on', kept: ['as it is'],
      kind: 'attached', bot: { id: RANGER.id, name: RANGER.name },
    }));
    await world.core().connection.add({ id, name, host });
  }

  let told = 0;
  const place = {
    world, all,
    orca: (more) => world.change((state) => { Object.assign(state.orca, more); }),
    /** `how` goes to the look, `options` to the core. */
    look: (how, options) => world.core(options).newConnections(...(how ? [how] : [])),
    /** Changes what stands in the record. */
    note: ({ id }, more) => world.records.change(id, (now) => ({ ...now, ...more })),
    record: async ({ id }) => (await world.records.read(id)).record ?? null,
    text: ({ file }) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null),
    /** What `gh` and `orca` were asked since the last time, in an order of its own: several can go at once. */
    asked() {
      const lines = world.journal().slice(told);
      told += lines.length;
      const after = (argv, flag) => argv[argv.indexOf(flag) + 1];
      return lines.map(({ event, argv, command, method, path: where }) => {
        if (event === 'call') return `gh ${method ?? argv.join(' ')} ${where ?? ''}`;
        if (command === 'repo add') return `orca repo add ${after(argv, '--path')} ${after(argv, '--environment')}`;
        return command === 'repo list' ? `orca repo list ${after(argv, '--environment')}` : `orca ${command}`;
      }).sort();
    },
  };
  place.orca({ hosts: all.map(({ host }) => sshHost(host)), environments: all.map(({ host }) => server(host)) });
  return place;
}

/** What each look asks once, in the order of `asked()`. */
export const LISTS = ['orca environment list', 'orca host list'];
export const askGitHub = ({ name }) => `gh GET user/codespaces/${name}`;
export const addRepository = ({ path: where, environment }) => `orca repo add ${where} ${environment}`;
export const listRepositories = ({ environment }) => `orca repo list ${environment}`;
export const ready = ({ id, name, host, repository, path: where }) => ({ id, name, host, repository, status: 'ready', path: where });
