// Shows a notification to the person, or fails when Orca did not show it.
const ANSWER_MS = 30_000;

export const openTell = (host) => async (title, body) => {
  // Orca refuses longer ones.
  const text = { title: title.slice(0, 120), body: body.slice(0, 1000) };
  const { delivered } = await host.call('notifications.show', text, { signal: AbortSignal.timeout(ANSWER_MS) });
  if (!delivered) throw new Error('Orca did not show it.');
};
