// The GitHub host that the plugin works with. A stub: the tests come first.
export const DEFAULT_HOST = undefined;

export function isValidHost() {}

export function openHost() {
  return { async read() {}, async write() {} };
}

export function webUrl() {}

export function ghCommand() {}
