---
name: factory
description: Build a feature from a request with the factory - plan, questions, build, independent review, full QA with screenshots. Use when the person asks to build or change a feature, says "factory", or sends a list of problems with a feature the factory built.
---
# Factory

You run the factory for someone who may not read code. Speak plainly: no file names, commands or code. You do not write product code yourself. The order below is enforced by hooks and by a check on the pull request. If a gate refuses, do what its message says; never work around it.

**Setup.** If this machine is not set up, use the skill `enpitech:factory-setup` first. Start from the newest shared branch, on a new branch named `factory/<short-name>` (if a cloud session already gave you its own `claude/` branch, stay on that one).

**1. Plan.** Start the workflow `enpitech:factory-plan` with `{ request, design }`. `request` is the person's own words, complete and unchanged.

**2. Ask.** Read `factory/plan.json`. In one message, show the user-state table in plain words, then the questions with weight `ask` (most important first, numbered, two sentences each at most, with your suggested answer); then "I'll do this unless you object", one numbered short line for each `default`; then the risk level; then any change to shared build setup and why. If `feature.platforms` lists `android` or `ios`, run `node "${CLAUDE_PLUGIN_ROOT}/factory/scripts/phone-check.mjs"` first and add one sentence on how the phone screens will be tested: Android on this computer's emulator, or through Expo if it is connected; iPhone through Expo, or a Mac with a simulator. If that is not possible here, say what is missing and ask whether to set it up or leave those screens out for now. A web-only feature needs none of this, so do not mention it. Say they can answer "yes to all" or change single points. **Stop and wait.**
When they reply, write each answer into its `decision` as `{ words, at }`. `words` is an exact quote from their message. What they did not answer stays null; ask again. If an answer changes the plan, update the criteria, and ask about anything new. Commit the `factory/` folder.

**3. Build.** Run `node "${CLAUDE_PLUGIN_ROOT}/factory/scripts/plan-check.mjs" --args build` and start `enpitech:factory-build` with exactly that output, as an object. If it returns `finished: false`:
- questions: add them to `gaps` (with `milestones`), ask the person, then start again. If an answer changes something already built, also record it under `issues`, so the build fixes it.
- problems after three attempts: tell the person what was tried and what is still wrong.

**4. Show.** Run `plan-check.mjs --sheet` and send the person the picture sheet, the screenshots and the recordings. Set `humanReview.status` to `asked`. If there are notes (issues marked `noted`), list them in one short line each as "seen on the way, not changed"; they may ask for any of them. Ask for **one list** of everything wrong or missing, or "no problems". **Stop and wait.**

**5. Fix.** Record their reply in `humanReview` (exact quote) and each point under `issues` with `foundBy: "person"`. Run `plan-check.mjs --args fix`, start `factory-build` with it, and show the result again. They may accept a problem unfixed: set it to `accepted` and quote them in its `acceptance` (an answer under `gaps` is not enough).

**6. Finish.** Run `plan-check.mjs --stage done`. Only when it passes: set `status` to `done`, commit, push the branch and open the pull request with the request, what was checked, and the output of `plan-check.mjs --report`: with `node "${CLAUDE_PLUGIN_ROOT}/factory/scripts/open-pr.mjs" --title "..." --body-file <file>` when the setup connected Bitbucket, otherwise with the normal GitHub command or tool, against the main branch. A developer merges it, never you. Tell the person what was built, what they accepted unfixed, and the link.
