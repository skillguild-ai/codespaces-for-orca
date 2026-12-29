## How long a plan holds

**24 hours** (decided by the maintainer, 2026-12-28, issue 24). 15 minutes was too short for real use: a person often answers a question some time after it was asked, and one delete plan ran out twice in a row before the answer came. A day covers an answer the same day or the next morning. What made the short time safe is kept: a plan is used once, the yes comes after the person saw the plan, and at the yes the facts are looked up again. A change on the way refuses the plan and shows the difference.

Each kind of plan had that check already, so none was added: a new Codespace drafts the plan again and compares account, payer, size, price and settings (`samePromise` in `core/plan.js`); a new size compares account, payer, the sizes and the price (`core/size.js`); a deletion looks at the Codespace again and compares what would be lost (`core/delete.js`); the template's copy compares the branch's head, whether the folder is there, and the right to push (`checkPlace` in `core/copy.js`). The signed-in account is checked for all four.

**Drawback.** A deletion that was begun but not confirmed (GitHub gave no clear answer, or the call was cut off) goes on with the same yes for up to 24 hours from the plan's showing, without a new look; before, that was 15 minutes. In that time the word "off" keeps Orca's connections out, but a start on GitHub's page and work there would not be seen. This needs an unconfirmed deletion and a start elsewhere afterwards, so it is rare; it was left as it is (decided by AI, 2026-12-28).

**What else was possible.** A longer or shorter time, or a time that the person sets. Keeping the 15 minutes for a deletion that was begun, counted from the yes: that would be a new rule that issue 24 did not ask for.
