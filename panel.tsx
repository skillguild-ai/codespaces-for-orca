// The panel: a look at the Codespaces, and a few clicks. What costs or destroys is left to the talk with a bot.
// Orca loads this file as it is. All that it shows comes from the worker (core/panel.js).
import {
  atom, Badge, Box, Button, Callout, Code, EmptyState, env, Heading, IconButton, Input, KeyValue, Link, plugin, Progress, read, Row, Select, set,
  shell, Spinner, Stack, Text, Textarea, update, type OrcaNode, type PanelContext,
} from 'orca';
import { long } from './core/use.js';

const DEFAULT_HOST = 'github.com';

type What = 'start' | 'stop' | 'open' | 'desktop';
type Trouble = { what: string; state: string; next: string };
type State = 'on' | 'off' | 'starting' | 'stopping' | 'not-known';
type Codespace = {
  name: string; title: string; repository: string | null; state: State; bot: string | null;
  since: string | null; isEstimate: boolean; endsAt: string | null; deletesAt: string | null;
  cost: { onMs: number; unseenMs: number; dollars: number | null; storagePerGbMonth: number };
  hasDesktop: boolean | null; desktop: { address: string } | null;
  problems: { code: string; text: string; next: string }[]; outcome: Note | null;
};
type Overview = { at: string; githubHost?: string; pricesReadOn: string; storagePerGbMonth: number; codespaces: Codespace[]; others: { name: string; state: State }[]; busy: Record<string, What> };
type Agent = { key: string; name: string };
type Note = { at: string; notices?: string[]; error?: Trouble; agents?: Agent[] };
type Yes = { what: string; name: string; words: string; at: string };
type Tools = { hasTools: boolean; isOwn: boolean; trouble?: Trouble };
type HostEntry = { host: string; signedIn: boolean; state: string };
type Hosts = { githubHost: string; hosts: HostEntry[] };

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const OLD_MS = 5 * MINUTE_MS; // what became of a click is told with its time then
const LIMIT_MS = 12 * HOUR_MS; // GitHub stops every Codespace after 12 hours
const SOON_MS = 72 * HOUR_MS; // a deletion that is nearer has the warning colour
const STATES: Record<State, { word: string; tone: 'success' | 'neutral' | 'accent' | 'warning' }> = {
  on: { word: 'On', tone: 'success' },
  off: { word: 'Off', tone: 'neutral' },
  starting: { word: 'Starting', tone: 'accent' },
  stopping: { word: 'Stopping', tone: 'accent' },
  'not-known': { word: 'Not known', tone: 'warning' },
};
const UNDER_WAY: Record<What, string> = {
  start: 'Starting it. This can take a few minutes.',
  stop: 'Stopping it. This can take a few minutes.',
  open: 'Opening its project in Orca.',
  desktop: 'Opening the way to its desktop. This takes some seconds.',
};

const overview = atom<Overview | null>(null);
const trouble = atom<Trouble | null>(null);
// What went wrong in the panel itself. What became of a click comes from the worker, which keeps it.
const troubles = atom<Record<string, Trouble | undefined>>({});
// Only here, and for one minute.
const password = atom<{ name: string; value: string } | null>(null);
const isInSettings = atom(false);
const activeHost = atom(DEFAULT_HOST);
const hostInfo = atom<Hosts | null>(null);
const hostSwitching = atom(false);
const hostSwitchError = atom<Trouble | null>(null);
const yeses = atom<Yes[] | null>(null);
const bots = atom<{ id: string; name: string }[] | null>(null);
const bot = atom<string | null>(null);
const tools = atom<Tools | null>(null);
const toolsBusy = atom(false);
const partTrouble = atom<Record<string, Trouble>>({});

// ---- What it asks the worker

async function ask<T>(name: string, input: object = {}): Promise<T & { error?: Trouble }> {
  try {
    return (await plugin.request(name, input as never, { timeoutMs: 110_000 })) as T & { error?: Trouble };
  } catch {
    const error = { what: 'The plugin did not answer.', state: 'What was done until then is not known.', next: 'Look again in a moment.' };
    return { error } as T & { error: Trouble };
  }
}

// Each look has a number, in the order in which they began. An answer is shown when it is newer than the one that
// is shown, also when a later look is under way: when each answer takes longer than the minute, they still come.
let looks = 0;
let shown = 0; // the look whose answer is shown
let fence = 0; // a look with a lower number began before a change that the panel made itself
// The worker takes its time after GitHub's list came, so a look that began later can bring an older moment. Among
// looks that were under way together, the moment decides; a look that began after the list shown came is taken
// as it is, also when the clock of this computer was put back meanwhile.
let shownAt = -Infinity; // the moment of the list shown
let begunBefore = 0; // the looks with a number up to this one were under way when it came
/** An answer that is on its way now is from before this change, and must not undo it. */
function fenceOff() {
  fence = ++looks;
}
async function look() {
  const mine = ++looks;
  const answer = await ask<Overview>('overview');
  if (mine < fence || mine < shown) return; // from before a change here, or older than the one shown
  const at = answer.error ? NaN : Date.parse(answer.at);
  if (mine <= begunBefore && at < shownAt) return; // under way with the one shown, and it saw an older moment
  shown = mine;
  set(trouble, answer.error ?? null);
  if (answer.error) return;
  shownAt = at;
  begunBefore = looks;
  if (answer.githubHost) set(activeHost, answer.githubHost);
  set(overview, answer);
}

const patch = (name: string, change: Partial<Codespace>) =>
  update(overview, (all) => all && { ...all, codespaces: all.codespaces.map((one) => (one.name === name ? { ...one, ...change } : one)) });
const setTrouble = (name: string, error?: Trouble) => update(troubles, (all) => ({ ...all, [name]: error }));

async function act(name: string, what: What, despite?: string[]) {
  fenceOff(); // an answer that is on its way is from before this click
  setTrouble(name);
  patch(name, { outcome: null });
  update(overview, (all) => all && { ...all, busy: { ...all.busy, [name]: what } });
  const { begun, error } = await ask<{ begun: boolean }>('act', { name, what, ...(despite && { despite }) });
  if (begun) return; // the worker posts the end
  if (error) setTrouble(name, error);
  await look();
}
async function leaveOn(name: string) {
  fenceOff();
  patch(name, { outcome: null });
  await ask('dismiss', { name });
  await look();
}

let hiding: ReturnType<typeof setTimeout> | undefined;
let secrets = 0;
function hide() {
  secrets += 1; // one that is on its way must not come any more
  forget();
}
function forget() {
  clearTimeout(hiding);
  set(password, null);
}
async function showPassword(name: string) {
  const mine = ++secrets;
  setTrouble(name);
  const { password: value, error } = await ask<{ password: string }>('password', { name });
  if (mine !== secrets) return;
  if (error) return setTrouble(name, error);
  forget();
  set(password, { name, value });
  hiding = setTimeout(forget, MINUTE_MS);
}

const setPart = (part: string, error?: Trouble) =>
  update(partTrouble, ({ [part]: before, ...others }) => (error ? { ...others, [part]: error } : others));

let openings = 0; // an answer that an earlier opening of Settings asked for counts no more
async function loadHosts() {
  const mine = openings;
  const answer = await ask<Hosts>('hosts');
  if (mine !== openings) return;
  setPart('hosts', answer.error);
  if (!answer.error) {
    set(activeHost, answer.githubHost);
    set(hostInfo, answer);
  }
}
async function loadYeses() {
  const mine = openings;
  const { yeses: list, error } = await ask<{ yeses: Yes[] }>('yeses');
  if (mine !== openings) return;
  setPart('yeses', error);
  if (!error) set(yeses, list);
}
async function loadBots() {
  const mine = openings;
  const { bots: list, error } = await ask<{ bots: { id: string; name: string }[] }>('bots');
  if (mine !== openings) return;
  setPart('tools', error);
  if (!error) set(bots, list);
}
let hostSwitches = 0;
async function switchHost(nextHost: string) {
  const current = read(hostInfo)?.githubHost ?? read(overview)?.githubHost ?? read(activeHost);
  if (nextHost === current) return;
  const openedAt = openings;
  const mine = ++hostSwitches;
  set(hostSwitching, true);
  set(hostSwitchError, null);
  const answer = await ask<{ githubHost: string }>('switch-host', { githubHost: nextHost });
  if (mine === hostSwitches && openedAt === openings) set(hostSwitching, false);
  if (answer.error) {
    if (mine === hostSwitches && openedAt === openings) set(hostSwitchError, answer.error);
    return;
  }
  fenceOff();
  hide();
  set(activeHost, answer.githubHost);
  set(overview, null);
  set(trouble, null);
  set(troubles, {});
  if (openedAt === openings) {
    update(hostInfo, (info) => info && { ...info, githubHost: answer.githubHost });
    set(yeses, null);
    setPart('yeses');
    void loadYeses();
  }
  void look();
}
let toolAsks = 0;
async function askTools(id: string, what: 'look' | 'give' | 'take') {
  const mine = ++toolAsks;
  set(bot, id);
  if (what === 'look') set(tools, null);
  set(toolsBusy, true);
  const answer = await ask<Tools>('tools', { bot: id, what });
  if (mine !== toolAsks) return; // another one was chosen meanwhile, or Settings opened anew
  set(toolsBusy, false);
  setPart('tools', answer.error);
  if (!answer.error) set(tools, answer);
}
function openSettings() {
  openings += 1;
  toolAsks += 1;
  set(hostInfo, null);
  set(hostSwitching, false);
  set(hostSwitchError, null);
  set(yeses, null);
  set(bots, null);
  set(bot, null);
  set(partTrouble, {});
  set(isInSettings, true);
  void loadHosts();
  void loadBots();
  void loadYeses();
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(
    plugin.on('acted', (payload) => {
      const { name, address, notices, error, agents } = payload as { name: string; address?: string } & Omit<Note, 'at'>;
      fenceOff();
      update(overview, (all) => {
        if (!all) return all;
        const { [name]: done, ...busy } = all.busy;
        return { ...all, busy };
      });
      patch(name, { outcome: { at: new Date().toISOString(), notices, error, agents }, ...(address && { desktop: { address } }) });
      void look();
    }),
    plugin.on('desktop-ended', (payload) => {
      fenceOff();
      patch((payload as { name: string }).name, { desktop: null });
      void look();
    }),
  );
  const timer = setInterval(() => read(ctx.visible) && void look(), MINUTE_MS);
  // Orca tells a panel no moment at which it is seen again.
  let wasSeen = read(ctx.visible);
  const seenAgain = setInterval(() => {
    const isSeen = read(ctx.visible);
    if (isSeen && !wasSeen) void look();
    wasSeen = isSeen;
  }, SECOND_MS);
  void look();
  return () => {
    clearInterval(timer);
    clearInterval(seenAgain);
    hide();
  };
}

// ---- Words

const time = (at: string, now: string) => {
  const [then, today] = [new Date(at), new Date(now)];
  const day = then.toDateString() === today.toDateString() ? {} : ({ day: 'numeric', month: 'short' } as const);
  return then.toLocaleString(env.locale, { ...day, hour: 'numeric', minute: '2-digit' });
};
const date = (at: string) => new Date(at).toLocaleDateString(env.locale, { day: 'numeric', month: 'short', year: 'numeric' });

const isOld = (at: string) => Date.now() - Date.parse(at) > OLD_MS;

type Fact = { label: string; value: string; tone?: 'warning' };
function factsOf({ state, bot, isEstimate, endsAt, deletesAt, cost: { onMs, dollars } }: Codespace, now: string): Fact[] {
  const facts: Fact[] = [{ label: 'Bot', value: bot ?? 'no bot' }];
  if (state === 'on') facts.push({ label: 'Stops by', value: endsAt ? `${isEstimate ? 'about ' : ''}${time(endsAt, now)}` : 'time not known' });
  if (state === 'off') {
    const isSoon = deletesAt !== null && Date.parse(deletesAt) - Date.parse(now) < SOON_MS;
    facts.push({ label: 'Deleted on', value: deletesAt ? `${date(deletesAt)}, unless started` : 'date not known', tone: isSoon ? 'warning' : undefined });
  }
  return [...facts, { label: 'This month', value: `${long(onMs)} · ${dollars === null ? 'price not known' : `about $${dollars.toFixed(2)}`}` }];
}

// ---- What it draws

const Failure = ({ error }: { error: Trouble }) => (
  <Callout tone="danger" title={error.what}>
    <Text>{`${error.state} ${error.next}`}</Text>
  </Callout>
);

function Buttons({ it }: { it: Codespace }) {
  const { name, state, desktop } = it;
  if (state === 'off') return <Row><Button size="sm" variant="solid" tone="accent" icon="play" onPress={() => act(name, 'start')}>Start</Button></Row>;
  if (state !== 'on') return null;
  return (
    <Row gap="xs" wrap>
      <Button size="sm" variant="solid" tone="accent" onPress={() => act(name, 'open')}>Open project</Button>
      <Button size="sm" variant="outline" onPress={() => act(name, 'stop')}>Stop</Button>
      {it.hasDesktop === false ? null : desktop ? (
        // Orca lets a panel open a page only within a second after a press, so nothing is asked before.
        <Button size="sm" variant="outline" icon="open-external" onPress={() => shell.openExternal(desktop.address).catch(() => {})}>Open in the browser</Button>
      ) : (
        <Button size="sm" variant="ghost" onPress={() => act(name, 'desktop')}>Open desktop</Button>
      )}
      {it.hasDesktop === false ? null : <Button size="sm" variant="ghost" onPress={() => showPassword(name)}>Show password</Button>}
    </Row>
  );
}

// An old one can say little about now, so the stop goes without the keys, and the core looks and asks again.
function AtWork({ name, agents, at, now }: { name: string; agents: Agent[]; at: string; now: string }) {
  const stop = () => act(name, 'stop', isOld(at) ? undefined : agents.map(({ key }) => key));
  return (
    <Callout tone="warning" title={isOld(at) ? `At ${time(at, now)} these agents were at work there` : 'Agents are at work there'}>
      <Stack gap="xs">
        <Text weight="semibold">{agents.map((agent) => agent.name).join(', ')}</Text>
        <Text>{isOld(at) ? 'The plugin looks again before it stops it. Files stay.' : 'A stop ends that work. Files stay.'}</Text>
        <Row gap="xs">
          <Button size="sm" tone="danger" onPress={stop}>Stop anyway</Button>
          <Button size="sm" variant="outline" onPress={() => leaveOn(name)}>Leave it on</Button>
        </Row>
      </Stack>
    </Callout>
  );
}

function Outcome({ name, note: { at, notices = [], error, agents }, now }: { name: string; note: Note; now: string }) {
  const old = isOld(at) ? (error?.what ?? notices.join(' ')) : '';
  return (
    <>
      {old ? <Text muted size="sm">{`At ${time(at, now)}: ${old}`}</Text> : null}
      {isOld(at) ? null : notices.map((text, i) => <Text key={i} size="sm">{text}</Text>)}
      {error && !isOld(at) ? <Failure error={error} /> : null}
      {agents ? <AtWork name={name} agents={agents} at={at} now={now} /> : null}
    </>
  );
}

const Frame = ({ children }: { children: OrcaNode }) => <Box border radius="lg" background="card" padding="lg" gap="md">{children}</Box>;

// A title is cut to one line. A name made elsewhere can be read whole, because a person tells it to a bot.
const Top = ({ name, state, below, isCut = false }: { name: string; state: State; below: string; isCut?: boolean }) => (
  <Stack gap="none">
    <Row justify="between">
      <Text weight="semibold" truncate={isCut}>{name}</Text>
      <Badge tone={STATES[state].tone}>{STATES[state].word}</Badge>
    </Row>
    <Text muted size="xs" truncate>{below}</Text>
  </Stack>
);

function TimeOn({ it: { since, endsAt, isEstimate }, now }: { it: Codespace; now: string }) {
  if (!since || !endsAt) return <Text size="sm">Since when it is on is not known. GitHub stops it 12 hours after its start.</Text>;
  const onMs = Date.parse(now) - Date.parse(since);
  const part = Math.min(100, Math.max(0, (onMs / LIMIT_MS) * 100)); // the clocks here and at GitHub differ
  return <Progress label={`On for ${isEstimate ? 'about ' : ''}${long(onMs)} of 12 h at most`} value={part} />;
}

function Item({ it, now, what }: { it: Codespace; now: string; what?: What }) {
  const own = read(troubles)[it.name];
  const secret = read(password);
  const { unseenMs } = it.cost;
  return (
    <Frame>
      <Top name={it.title} state={it.state} below={it.repository ?? 'repository not known'} isCut />
      {it.state === 'on' ? <TimeOn it={it} now={now} /> : null}
      <KeyValue items={factsOf(it, now)} />
      {unseenMs >= MINUTE_MS ? <Text muted size="xs">{`Not watched for ${long(unseenMs)} (for example while this computer was off): not counted.`}</Text> : null}
      {it.problems.map(({ code, text, next }) => (
        <Callout key={code} tone="warning" title={text}>
          <Text>{next}</Text>
        </Callout>
      ))}
      {it.outcome ? <Outcome name={it.name} note={it.outcome} now={now} /> : null}
      {own ? <Failure error={own} /> : null}
      {it.state === 'on' && it.desktop ? <Input label="Ready. Click Open in the browser, or copy this address" value={it.desktop.address} /> : null}
      {secret?.name === it.name ? (
        <Row gap="xs" align="end">
          <Input label="Password of the desktop, shown for one minute" value={secret.value} />
          <Button size="sm" variant="outline" onPress={hide}>Hide</Button>
        </Row>
      ) : null}
      {what ? <Text muted size="sm">{UNDER_WAY[what]}</Text> : <Buttons it={it} />}
    </Frame>
  );
}

const Section = ({ title, children }: { title: string; children: OrcaNode }) => (
  <Frame>
    <Heading level={2}>{title}</Heading>
    {children}
  </Frame>
);

function Yeses() {
  const list = read(yeses);
  const error = read(partTrouble).yeses;
  return (
    <Section title="Your approvals">
      {error ? <Failure error={error} /> : null}
      {!list && !error ? <Spinner label="Looking" /> : null}
      <Text muted size="sm">Your yes to the last 20 Codespaces that were made, resized or deleted.</Text>
      {list?.length === 0 ? <Text muted>Nothing yet.</Text> : null}
      {(list ?? []).map(({ what, name, words, at }, i) => (
        <Stack key={i} gap="none">
          <Text>{`"${words}"`}</Text>
          <Text muted size="sm">{`${what} ${name}, ${new Date(at).toLocaleString(env.locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`}</Text>
        </Stack>
      ))}
    </Section>
  );
}

function BotTools() {
  const [list, chosen, has] = [read(bots), read(bot), read(tools)];
  const error = read(partTrouble).tools ?? has?.trouble;
  const isBusy = read(toolsBusy);
  const words = has && (has.isOwn ? 'This bot has the tools.' : has.hasTools ? 'This bot has the tools from the settings of your agent tool, so take them out there.' : 'This bot does not have the tools.');
  return (
    <Section title="Which bots may use the plugin">
      <Text muted size="sm">With the plugin's tools a bot can look after your Codespaces when you talk to it. Open chats of that bot get them from their next turn on.</Text>
      {error ? <Failure error={error} /> : null}
      {!list && !error ? <Spinner label="Looking" /> : null}
      {list ? (
        <Select label="Bot" placeholder="Choose a bot" value={chosen ?? undefined} options={list.map(({ id, name }) => ({ value: id, label: name }))} onChange={(id) => void askTools(id, 'look')} />
      ) : null}
      {chosen && isBusy ? <Spinner label="Asking Orca" /> : null}
      {chosen && !isBusy && has ? (
        <Row gap="xs" wrap>
          <Text>{words}</Text>
          {has.isOwn ? <Button size="sm" variant="outline" onPress={() => askTools(chosen, 'take')}>Take them back</Button> : null}
          {has.hasTools ? null : <Button size="sm" onPress={() => askTools(chosen, 'give')}>Give the tools</Button>}
        </Row>
      ) : null}
    </Section>
  );
}

const CurrentHost = ({ host, signedIn }: { host: string; signedIn: boolean }) => (
  <Row gap="xs" align="center" wrap>
    <Text muted size="sm">Current host:</Text>
    <Text weight="semibold" size="sm">{host}</Text>
    {signedIn ? null : <Text tone="warning" size="sm">(not signed in)</Text>}
  </Row>
);

function GitHubHost() {
  const info = read(hostInfo);
  const error = read(partTrouble).hosts;
  const switchError = read(hostSwitchError);
  const isSwitching = read(hostSwitching);
  const current = info?.githubHost ?? read(overview)?.githubHost ?? read(activeHost);
  const signedIn = info?.hosts.filter((one) => one.signedIn) ?? [];
  const notSignedIn = info?.hosts.filter((one) => !one.signedIn) ?? [];
  const activeIsSignedIn = signedIn.some((one) => one.host === current);
  const activeInNotSignedIn = notSignedIn.some((one) => one.host === current);
  const showCurrentRow = signedIn.length < 2 || !activeIsSignedIn;
  const directTarget = signedIn.length === 1 && signedIn[0].host !== current ? signedIn[0].host : null;
  return (
    <Section title="GitHub host">
      {error ? <Failure error={error} /> : null}
      {!info && !error ? <Spinner label="Checking signed-in hosts" /> : null}
      {info ? (
        <>
          {showCurrentRow ? <CurrentHost host={current} signedIn={activeIsSignedIn} /> : null}
          {signedIn.length >= 2 ? (
            <Select
              label="GitHub host"
              placeholder="Choose a GitHub host"
              value={activeIsSignedIn ? current : undefined}
              options={signedIn.map(({ host }) => ({ value: host, label: host }))}
              disabled={isSwitching}
              onChange={(next) => void switchHost(next)}
            />
          ) : null}
          {directTarget ? (
            <Row>
              <Button size="sm" variant="solid" tone="accent" disabled={isSwitching} onPress={() => void switchHost(directTarget)}>
                {`Switch to ${directTarget}`}
              </Button>
            </Row>
          ) : null}
          {isSwitching ? <Spinner label="Switching host" /> : null}
          {switchError ? <Failure error={switchError} /> : null}
          {notSignedIn.map(({ host, state }) => (
            <Stack key={host} gap="xs">
              <Text muted size="xs">
                {state === 'timeout'
                  ? `${host} is not reachable now. To sign in, run:`
                  : `${host} is not signed in. To sign in, run:`}
              </Text>
              <Code block>{`gh auth login -h ${host} -s codespace`}</Code>
            </Stack>
          ))}
          {activeIsSignedIn ? (
            <Stack gap="xs">
              <Text muted size="xs">To use another GitHub host, sign in first:</Text>
              <Code block>{'gh auth login -h <name>.ghe.com -s codespace'}</Code>
            </Stack>
          ) : !activeInNotSignedIn ? (
            <Stack gap="xs">
              <Text muted size="xs">{`To sign in to ${current}, run:`}</Text>
              <Code block>{`gh auth login -h ${current} -s codespace`}</Code>
            </Stack>
          ) : null}
        </>
      ) : null}
    </Section>
  );
}

function Settings() {
  const all = read(overview);
  const current = all?.githubHost ?? read(activeHost);
  const isEnterprise = current !== DEFAULT_HOST;
  return (
    <>
      <Row justify="between">
        <Heading>Settings</Heading>
        <Button size="sm" variant="outline" onPress={() => set(isInSettings, false)}>Back</Button>
      </Row>
      <GitHubHost />
      <BotTools />
      <Yeses />
      {all ? (
        <Text muted size="xs">
          {isEnterprise
            ? `Estimates at GitHub's prices of ${date(`${all.pricesReadOn}T12:00:00`)}. Organizations and enterprises have no free hours. Storage: $${all.storagePerGbMonth} a month for each GB, also while off.`
            : `Estimates at GitHub's prices of ${date(`${all.pricesReadOn}T12:00:00`)}, before free hours. Storage: $${all.storagePerGbMonth} a month for each GB, also while off.`}
        </Text>
      ) : null}
    </>
  );
}

function Everyday() {
  const all = read(overview);
  const error = read(trouble);
  const current = all?.githubHost ?? read(activeHost);
  const isEnterprise = current !== DEFAULT_HOST;
  // Of those made elsewhere only what is on, starts or stops, because that costs money.
  const elsewhere = all?.others.filter(({ state }) => ['on', 'starting', 'stopping'].includes(state)) ?? [];
  return (
    <>
      <Stack gap="none">
        <Row justify="between">
          <Heading>Codespaces</Heading>
          <Row gap="xs">
            <IconButton icon="refresh" label="Look again" onPress={look} />
            <IconButton icon="settings" label="Settings" onPress={openSettings} />
          </Row>
        </Row>
        {isEnterprise ? <Text muted size="xs">{current}</Text> : null}
      </Stack>
      {error ? <Failure error={error} /> : null}
      {!all && !error ? <Spinner label="Asking GitHub" /> : null}
      {all?.codespaces.length === 0 ? (
        <EmptyState icon="cloud" title={all.others.length ? 'The plugin has made no Codespace yet' : 'No Codespace yet'} description="Tell your bot what you want:">
          <Stack gap="sm">
            <Textarea label="A sentence for your bot" labelHidden value="Make a Codespace for <owner/repository>." rows={3} />
            <Row justify="center"><Button size="sm" variant="outline" onPress={openSettings}>Choose which bot may use the plugin</Button></Row>
          </Stack>
        </EmptyState>
      ) : null}
      {all?.codespaces.map((it) => <Item key={it.name} it={it} now={all.at} what={all.busy[it.name]} />)}
      {elsewhere.map(({ name, state }, i) => <Frame key={i}><Top name={name} state={state} below="Not made by this plugin" /></Frame>)}
      {all?.codespaces.length ? (
        isEnterprise ? (
          <Text muted size="xs">Estimates at GitHub's list prices. Billed to your organization or enterprise.</Text>
        ) : (
          <Text muted size="xs">Estimates, before free hours. <Link href="https://github.com/settings/billing">Your real bill</Link></Text>
        )
      ) : null}
    </>
  );
}

const Panel = () => <Box maxWidth={640} gap="md">{read(isInSettings) ? <Settings /> : <Everyday />}</Box>;
export default Panel;
