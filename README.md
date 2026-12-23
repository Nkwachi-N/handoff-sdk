# Handoff

A proof-of-concept TypeScript SDK for a customer support agent that:

1. **Chooses the right next step** on every message: answer, check, ask or hand over.
2. **Hands over properly**, so the person taking over has the summary and the checks already done.
3. **Gets the cause fixed**: recurring problems become one evidenced ticket, and a coding agent can propose a fix for small, approved bugs.

It is modelled on a crypto exchange. Every customer, transaction and help article in it is made up.

## Documentation

- [Integration guide](docs/INTEGRATION.md): how to connect your own help centre, customer data, support desk, issue tracker and model.
- [System design](docs/SYSTEM_DESIGN.md): what it does and why, with trade-offs, limitations and future improvements.

## Try it

Needs Node 22.13 or newer.

```bash
npm install
npm test            # 29 tests of the SDK, detector and coding agent runner
npm run demo        # replays six customers with missing deposits
```

With no API key, the demo uses a rule-based stand-in for the model, so it runs offline. To use Claude, copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`.

The demo ends by printing the command for the fix:

```bash
git init && git add -A && git commit -m "Initial commit"   # the runner works on a branch
npm run demo
npm run fix -- --ticket ISS-1
```

`npm run fix` starts a coding agent (Claude Code by default, set `HANDOFF_CODING_AGENT_CMD` to change it). To see the runner's guard rails without one, use the stub, which applies a pre-written fix:

```bash
npm run fix -- --ticket ISS-1 --agent-cmd "node ../scripts/stub-coding-agent.mjs good"
```

Merge the branch and run `npm run demo` again: the same six customers are now answered with a check, and nothing is handed over.

## How the agent decides

| Next step | When | Example |
|---|---|---|
| Answer | Same answer for everyone, backed by a help article | "What are the level 2 limits?" |
| Check | Depends on this customer's account, and the agent can look it up | "Why is my deposit pending?" |
| Ask | A detail is missing and the agent cannot look it up | No deposit found, so it asks for the transaction hash |
| Hand over | Risky, records disagree, needs an action the agent cannot take, or the customer wants a person | "I didn't make this withdrawal" |

On each message (`src/agent.ts`):

1. If a person already has the conversation, the message is added to their case.
2. Fixed safety rules run before the model. Fraud, account access and "I want a person" go straight to handover (`src/policy.ts`).
3. The model looks things up with read-only tools and proposes a step.
4. The SDK checks the step is allowed. An answer needs a help article. A check needs a lookup. An ask is rejected unless the account was checked first.
5. Replies are checked: no requests for passwords or seed phrases, no promises about money or follow-ups, and a second model call compares the reply with the evidence.
6. If anything fails twice, or the model or a lookup is down, the case goes to a person.

The handover message to the customer is written by the SDK, not the model.

## From recurring issue to fix

- `src/detector.ts` runs in the background. It counts different customers per cause, not messages, and flags a cause at five customers in 24 hours, or one for a serious cause.
- Software faults become one ticket per cause. Ticket text is built from structured fields with names, emails, wallet addresses and hashes removed.
- Once a person confirms the ticket, the agent tells the next affected customer it is a known problem.
- `agents/fixer.ts` only starts on a ticket a person has approved. The coding agent may only touch `sample-app/src` and `sample-app/test`, must add a test that fails on the old code, and never merges.

## Plugging in your own systems

Each outside system sits behind a small interface in `src/types.ts`. Replace the demo version with your own.

```ts
import { createSupportAgent, createIssueDetector, claudeModel, jiraTracker, Store } from "./src/index.ts";

const store = new Store("handoff.db");
const issues = jiraTracker({ baseUrl, email, apiToken, projectKey });

const agent = createSupportAgent({
  model: claudeModel(),
  store,
  issues,
  connectors: {
    knowledge,     // search(query)
    customerData,  // getDeposits(session), read-only
    blockchain,    // lookupTransaction(session, hash)
    handover,      // createCase(summary), addMessage(ref, text)
  },
});

const result = await agent.reply({ session, conversationId, message });
// result.step: "answer" | "check" | "ask" | "handover"

createIssueDetector({ store, issues }).start(60_000);
```

`session` comes from your app's sign-in, never from chat text, so a customer cannot reach another account by typing an ID.

## What has been verified

| Part | Status |
|---|---|
| Decision loop, safety rules, reply checks, handover, case log | Tested (`test/agent.test.ts`) |
| Issue detector, one ticket per cause, known-issue replies, redaction | Tested (`test/detector.test.ts`) |
| Coding agent runner and its guard rails | Tested with a stub agent (`test/fixer.test.ts`) |
| Whole loop: demo, fix, merge, replay | Run by hand with the stand-in model and stub agent |
| Claude as the model | Written, **not yet run** against the API |
| The 40-conversation test set (`npm run eval`) | Written, **no real scores yet** |
| A real coding agent fixing the planted bug | **Not yet run** |
| Jira adapter (`src/connectors/jira.ts`) | Written from the API docs, **not yet run** against a Jira site |

The stand-in model is a set of rules. It proves the plumbing works and says nothing about how well an AI model decides. Publish scores only from `npm run eval` with a real model.

## Limitations

- **Made-up data.** Scores on this test set do not predict a real resolution rate.
- **Placeholder rules.** Confirmation counts, limits and flagging thresholds are assumptions.
- **One journey in depth.** Only the missing crypto deposit is handled end to end.
- **A planted bug.** It was chosen to be small and reproducible. Real bugs are often harder.
- **No follow-up messages.** The agent only replies when the customer writes, so it never promises one.
- **Keyword safety rules.** They hand over some harmless messages and can miss unusual wording, though the model can still hand over.
- **Not production-ready.** No load testing, monitoring, real sign-in or data protection review.

## Layout

```
docs/           integration guide and system design
src/            the SDK: agent, policy, detector, store, model adapters, connectors
sample-app/     a tiny deposit-matching app with the planted bug
agents/         the coding agent runner
demo/           the six-customer replay
evals/          40 test conversations and the runner
test/           unit and integration tests
```
