# Feature factory

`/enpitech:factory` builds a feature from a plain-language request, for people who may not read code.

1. **Plan**: research, then a specification where every requirement has a number. An independent agent looks for gaps.
2. **Ask**: the person answers the open questions. Nothing is built before that.
3. **Build**: each milestone is built, checked, and reviewed by an agent that did not write it.
4. **QA**: the finished feature is tested against every numbered requirement, with a screenshot, recording or log for each.
5. **Show**: the person sees the proof and gives one list of problems, which goes through the same steps.

## What is enforced by code

| Rule | Where |
| --- | --- |
| An answer counts only if it quotes words the person really sent | `hooks/on-user-prompt.mjs` |
| No product code before the plan is complete and answered | `hooks/pre-edit.mjs`, `hooks/pre-workflow.mjs` |
| The build works from the plan's full list; a shortened list is refused | `hooks/pre-workflow.mjs` |
| A review counts only if the review agent finished, on the required model, on exactly this code | `hooks/on-agent-stop.mjs` |
| No push to a shared branch, no forced push, no merge, no unapproved change to packages or build setup | `hooks/pre-bash.mjs`, `hooks/pre-edit.mjs` |
| "Done" needs a review verdict, a QA verdict and proof for every requirement | `scripts/plan-check.mjs` |
| All of it again on the pull request, with settings from the base branch | `scripts/ci-gate.mjs` |

## What it does not guarantee

- That a reviewer's judgment is right. Every requirement also carries proof a person can look at.
- That nobody forged the record. The plan, the replies and the review records are files in the branch, and the hooks read commands as text: they stop ordinary attempts, not a program written to get around them. Require a developer's approval on the pull request; the check lists what they should confirm.
- That an agent's branch is recognised. The check knows it by its name (`factory/` or `claude/`) or its plan; other branches pass as ordinary work.

The rules apply only during factory work: an active plan in the repository, or a cloud session connected by `factory-setup`. Everyone else using this plugin never meets them.

## Use it

- **In a repository, or with GitHub**: open it in Claude Code, on your computer or as a cloud session with that repository chosen, and run `/enpitech:factory`. No setup.
- **In a cloud session with a Bitbucket repository**: start a session with "No repository" and run `/enpitech:factory-setup`. It asks for the repository link, then for a key through Claude's secure form.
- **Checks**: the project's own `typecheck`, `lint`, `test` and `build` scripts are used. To choose others, add `factory.config.json` (`templates/factory.config.json`).
- **Phone screens** (mobile apps): QA uses an Android emulator or iPhone simulator on this machine when there is one, otherwise Expo's cloud if the connector is on. Both are optional; without either, phone requirements are reported as not checked. `scripts/phone-check.mjs` says what a machine can do.
- **Pull request check**: see `templates/` for GitHub Actions and Bitbucket Pipelines. Make both parts required checks, or they only warn.

Tests: `node --test factory/test/*.test.mjs`
