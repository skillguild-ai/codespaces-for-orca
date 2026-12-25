// An error that a person or an agent can act on (spec agent-tools, "Clear errors").
// `code` is for programs. `what` says what failed, `state` what state things are in now,
// `next` what the person or the agent can do. The message is the three together. None holds a token.
import { redact } from './secrets.js';

export class PluginError extends Error {
  constructor(code, { what, state, next, ...details }, options) {
    const said = { what: redact(what), state: redact(state), next: redact(next) };
    super(`${said.what} ${said.state} ${said.next}`, options);
    this.name = 'PluginError';
    Object.assign(this, details, { code, ...said });
  }
}

// The three parts for a person. What is no error of ours is a fault, and its state is not known.
export const errorOf = ({ what, state, next, message }) =>
  what === undefined
    ? { what: `The plugin failed: ${redact(String(message))}`, state: 'What was done until then is not known.', next: 'Look again, then try again.' }
    : { what, state, next };
