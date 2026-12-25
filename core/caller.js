// Who calls a tool. Orca gives each chat an id in its environment, and its command `orca bot chats` marks
// the chat with that id. It leaves workers out, so a worker is told from its bot. An agent inside a chat
// uses the same server and counts as the bot. This keeps honest agents from a mistake; it is no wall
// against one that wants to get around it (design.md, "Who calls a tool").
export function openCaller(orca) {
  // The answer when exactly one chat of the list is the one that calls, else null.
  const chat = ({ bot, chats }) => (chats.filter(({ self }) => self === true).length === 1 ? bot : null);

  return {
    // Whether the call comes from this bot. Not known counts as no.
    isBot: (id) => orca.chats(id).then((answer) => chat(answer) !== null, () => false),

    // { who: 'bot' | 'worker', name }, or { who: 'unknown', why }.
    async who() {
      try {
        const answer = await orca.chats();
        const name = chat(answer);
        if (name) return { who: 'bot', name };
        if (answer.bot && !answer.chats.some(({ self }) => self === true)) return { who: 'worker', name: answer.bot };
        return { who: 'unknown', why: 'Orca does not say which chat it is.' };
      } catch (error) {
        return { who: 'unknown', why: error.what ?? error.message };
      }
    },
  };
}
