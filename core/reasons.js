// The words for the reasons that the scripts on a Codespace give, when something could not be looked at.
import { short } from './foreign-text.js';

const WORDS = {
  'timed-out': 'it did not answer in time',
  'orca-not-there': 'Orca is not on this Codespace yet',
  'orca-gave-no-answer': 'Orca there gave no answer',
  'answer-not-understood': 'its answer was not understood',
  'list-shortened': 'the list was too long, and its end is missing',
  'not-on-this-system': 'this system has no such list',
  'not-readable': 'it could not be read',
  'not-there': 'it is not there',
  'template-not-there': "the part of the plugin's template is not there",
  'no-jq': 'the program jq is not there',
  'no-timeout': 'the program timeout is not there',
  'no-flock': 'the program flock is not there',
  'no-git': 'git is not there',
  'git-too-old': 'git there is too old',
  'no-remote': 'it has no address of another place to compare with',
  'remote-is-on-this-computer': 'the place to compare with is on the same Codespace',
  'sign-in-refused': 'the other place did not take the sign-in',
  'remote-not-found': 'the repository was not found at the other place',
  'fetch-failed': 'the other place gave no usable answer',
};

// One that this version does not know comes as it is: the template there can be newer.
export const inWords = (reason) => (Object.hasOwn(WORDS, reason) ? WORDS[reason] : short(reason));
