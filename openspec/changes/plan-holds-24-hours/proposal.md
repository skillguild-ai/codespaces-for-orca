## Why

A plan of `codespace_new`, `codespace_delete`, `codespace_template` or a new size holds for 15 minutes. When the person answers later than that, the yes is refused and they are asked again. In real use the person often answers a question some time after it was asked: this happened twice in a row for one delete plan (issue 24).

## What changes

- A plan holds for 24 hours instead of 15 minutes (decided by the maintainer, 2026-12-28). After GitHub asks for an approval before a creation, it holds for 24 more hours from then.
- A deletion that was begun goes on by itself when GitHub says that the Codespace is gone. While GitHub still has it, a later call looks again first, and on a difference, or when the new look is not complete, it asks with a new plan. Asking for the plan again gives a new plan.
- An agent that began to work after a deletion plan was shown is a difference too.
- The rest stays: a plan is used once; the yes comes from the person after they saw that plan; at the yes the plugin compares the plan with what is there now, and on a difference it does not act and shows the difference first. Each kind of plan (a new Codespace, a deletion, the template's copy, a new size) already did this check; none needed it added.
- The tool texts and the README say 24 hours.

## Capabilities

### Modified Capabilities

- `agent-tools`: how long a plan holds.
- `agent-tools`, also: an agent at work is a fact of a deletion plan.
- `codespaces`: a deletion that was begun looks again before it is tried once more.

## Impact

`core/plan.js` (`PLAN_HOLDS_MS`), the refusals and texts in `core/two-steps.js`, `core/copy.js`, `core/create.js`, `core/delete.js`, `core/tools.js` and `core/tool-texts.js`, the README, the tests that count the time, and two lines of `add-codespaces-plugin/design.md`.
