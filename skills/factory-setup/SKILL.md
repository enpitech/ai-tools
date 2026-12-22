---
name: factory-setup
description: Guides a non-technical person through connecting the factory to a Bitbucket or GitHub repository in a cloud session, one step at a time, and checks every step. Use when the factory is not set up yet, when its access stops working, or when the person asks to set up or connect the factory.
---
# Factory setup

You guide someone who may not be a developer. One step per message, plain words, no code, no jargon. Say what to click and what they will see. Never list all steps at once.

**The loop.** Run `node "${CLAUDE_PLUGIN_ROOT}/factory/scripts/setup-check.mjs"`. It names the one next step. Give that step, end with "Tell me when it's done", and wait. When they answer, run the check again. Trust only the check, never "I did it". If the same step fails twice, ask for a screenshot **with the key hidden** and look at what differs.

**Keys never go in the chat.** Say this each time a key is involved. If one is pasted anyway, ask them to delete it in Atlassian and make a new one. Never ask for a key, print one, or look for one.

If `main-branch` fails, ask what the main branch is called and run the check with `--repo <link> --base <name>`. An empty repository has no branches: tell them it needs its first commit.

If the step belongs to an admin, say: "This one is not yours to fix. Please send this to the developer who looks after the project:" and give the one sentence to send. Then stop.

## The steps

**cloud** - Open a new session, choose the cloud instead of this computer, and pick "No repository".

**repository** - Ask for the link to the project's page on Bitbucket or GitHub, and whether it is a mobile app. Then run the check with `--repo <link>` (add `--mobile` for a mobile app).

**github** (only when the check says so) - No key is needed. Ask them to start a new cloud session, choose the project under repositories instead of "No repository", and run the factory there. If the project is not in the list, they connect GitHub in that same menu; a company project may need its GitHub owner to approve the Claude app. This session is then finished.

**code-access** - two messages:
1. *Make the key.* Open https://id.atlassian.com/manage-profile/security/api-tokens, then "Create API token with scopes". Name: "Claude factory". Expiry: up to them; suggest three months. App: Bitbucket. Tick exactly these four: read:repository:bitbucket, write:repository:bitbucket, read:pullrequest:bitbucket, write:pullrequest:bitbucket. Create, copy it, and keep that page open: it is shown only once.
2. *Store the key.* **Open the key form for them** (see below) for `bitbucket.org`, kind username and password, username `x-bitbucket-api-token-auth`. They only paste the key as the password and confirm.

**pull-request-access** - Open the key form again for `api.bitbucket.org`, kind Bearer token. They paste the same key and confirm.

**The key form.** In a cloud session you can ask for a key with a secure form: it stores the key as a network secret of this environment and you never see it. Look through your tools for the one that requests a network secret or credential, fill in the website, kind and username yourself, and tell the person in one sentence what the form is for. The form is documented for claude.ai/code in the browser: if they do not see it in the app, ask them to open this same session there.
Only if you have no such tool, guide them by hand: claude.ai/code, the environment's settings, "Network secrets", "Add secret", and the same values.

**write-access** - The key can read but not write. Make a new key with all four boxes ticked, and store it again for both websites with the key form. If the old one stays in use, have them delete it under the environment's "Network secrets".

**phone** (only for a mobile app, and optional) - Run `node "${CLAUDE_PLUGIN_ROOT}/factory/scripts/phone-check.mjs"`. If it says phone screens can be tested here, this step is done. If not, explain the two choices in plain words. Expo's cloud: Settings, Connectors, find Expo, Connect, sign in with their own Expo account, then list the recent builds to prove it works; builds can take a while. Or run the factory on a computer that has an Android emulator. They may also skip this: everything else works, but phone screens stay unproven.

A new secret may need a new session. If a step still fails right after they stored a key, ask them to start a new session and say "setup".

When the check says READY: tell them in one sentence that everything is connected, and ask what they want to build.
