# Integration guide

How to connect Handoff to your own product. The SDK holds the decision logic. You supply the pieces that touch your systems.

| You provide | What it is | Interface |
|---|---|---|
| A session | Who the signed-in customer is | `Session` |
| Four connectors, plus one optional | Help content, customer data, blockchain lookup, handover, and an optional withdrawal pause | `Connectors` |
| A model | The AI model that proposes each step | `Model` |
| An issue tracker | Where recurring faults become tickets | `IssueTracker` |
| Your rules (optional) | Your own contact reasons, handover rules, guidance for the model, limits and customer-facing texts, as a JSON file | `RulesConfig` |

All interfaces are in [`src/types.ts`](../src/types.ts) and [`src/model/types.ts`](../src/model/types.ts). The demo versions in [`src/connectors/demo.ts`](../src/connectors/demo.ts) are working examples of each.

Handoff is not published to npm. Copy `src/` into your project or import it by path. It needs Node 22.13 or newer and runs TypeScript directly with `tsx`.

## 1. Pass the session from your sign-in

```ts
const session = { customerId: req.user.id }; // from your auth middleware
```

Never build the session from anything the customer typed. Every lookup is scoped to this ID, which is what stops one customer reading another's account.

## 2. Write the connectors

Each connector is a plain object with async methods. Throw an `Error` when your system fails: the SDK retries once, then tells the customer it cannot check and hands over.

**Knowledge** returns help articles for a query, best match first. The agent may only answer from an article this returns.

```ts
const knowledge: KnowledgeConnector = {
  async search(query) {
    const hits = await helpCentre.search(query);
    return hits.map((h) => ({ id: h.id, title: h.title, url: h.url, body: h.text }));
  },
};
```

**Customer data** is read-only. There is deliberately no method that moves money or changes an account.

```ts
const customerData: CustomerDataConnector = {
  async getDeposits(session) {
    return ledger.depositsFor(session.customerId); // must filter by the session, not by an argument
  },
};
```

**Blockchain lookup** takes the session as well as the hash, so it can say where the transaction went relative to this customer without exposing anyone else's details.

```ts
const blockchain: BlockchainConnector = {
  async lookupTransaction(session, hash) {
    const tx = await chainProvider.getTransaction(hash);
    if (!tx) return { found: false };
    const destination = classify(tx, await addressesFor(session.customerId));
    if (destination === "other_address") return { found: true, destination }; // no details for other people's transactions
    return { found: true, destination, status, network, asset, amount, confirmations, requiredConfirmations };
  },
};
```

`destination` is one of `customer_address`, `customer_address_different_case`, `wrong_network` or `other_address`. These values end up in tickets as evidence, so keep them free of personal data.

**Handover** creates a case in your support desk and returns a reference the customer can quote.

```ts
const handover: HandoverConnector = {
  async createCase(c) {
    const ticket = await supportDesk.createConversation({
      customerId: c.customerId,
      priority: c.urgency,           // "normal" | "high" | "urgent"
      note: c.summary,               // what was reported, checked and found
      attachments: { checks: c.checksDone, transcript: c.transcript },
    });
    return { ref: ticket.reference };
  },
  async addMessage(ref, text) {
    await supportDesk.addCustomerMessage(ref, text); // the customer wrote again after the handover
  },
};
```

If `createCase` fails twice, the customer is told the case could not be passed on and is asked to write again. They are never told a person has it when nobody does.

`c.actionsTaken` lists anything the agent did before handing over, such as `withdrawals_paused`. Show it to the person taking the case.

**Account safety** is optional and is the only connector that changes anything. When a customer reports signs that someone else is in their account, or says they were scammed, the agent pauses withdrawals before it hands over.

```ts
const accountSafety: AccountSafetyConnector = {
  async pauseWithdrawals(session, reason) {
    await core.placeWithdrawalHold(session.customerId, { source: "support-agent", reason });
    return { paused: true };
  },
};
```

Keep it to this:

- **Pause withdrawals only.** A full account lock would stop the customer selling in a falling market.
- **Make it safe to call twice.** The agent may call it again if the customer writes again before a person picks up.
- **Give the agent no way to lift it.** The interface has no such method on purpose. A person lifts the pause after checking identity.

If the pause fails, the customer is not told it worked, and the handover summary starts with a line telling the person to pause by hand. Leave this connector out and these cases are handed over without a pause.

**Reset process.** For a lost phone or forgotten password, the agent points the customer to your reset process. It finds it through the knowledge connector, so add a help article that says where the process is in your app. With no such article, the agent hands these customers over.

## 3. Choose a model

```ts
import { claudeModel } from "./src/index.ts";
const model = claudeModel(); // reads ANTHROPIC_API_KEY and HANDOFF_MODEL
```

To use another provider, implement `Model`: one method, `complete({ system, messages, tools })`, that returns the model's tool calls. The model must be forced to answer with a tool call every time. See [`src/model/claude.ts`](../src/model/claude.ts) for a 40-line example.

## 4. Call the agent from your chat backend

```ts
import { createSupportAgent, Store } from "./src/index.ts";

const store = new Store("handoff.db"); // the case log
const agent = createSupportAgent({ model, store, issues, connectors: { knowledge, customerData, blockchain, handover } });

app.post("/support/messages", async (req, res) => {
  const result = await agent.reply({
    session: { customerId: req.user.id },
    conversationId: req.body.conversationId,
    message: req.body.text,
  });
  res.json({ reply: result.reply, step: result.step, caseRef: result.caseRef });
});
```

`result` contains:

| Field | Meaning |
|---|---|
| `step` | `answer`, `check`, `ask` or `handover` |
| `reply` | The message to show the customer |
| `cause` | The contact reason, from the fixed list in `src/causes.ts` |
| `caseRef` | Set when a person now has the conversation |
| `knownIssue` | Ticket ID, when the case matched a confirmed known issue |
| `actions` | Actions taken on the account this turn, such as `withdrawals_paused`. Usually empty |
| `trace` | Lookups made, steps rejected by the SDK and checks run, for your logs |

Two things to handle on your side:

- **One message at a time per conversation.** The SDK does not lock a conversation. Queue a customer's messages so two are not processed at once.
- **After a handover, keep calling `agent.reply`.** It adds later messages to the open case instead of starting over. When your support person closes the case, start a new `conversationId`.

## 5. Connect the issue tracker and run the detector

```ts
import { createIssueDetector, jiraTracker } from "./src/index.ts";

const issues = jiraTracker({ baseUrl, email, apiToken, projectKey });
const detector = createIssueDetector({ store, issues, namesToRedact: () => [] });
detector.start(60_000); // a background job, separate from conversations
```

The detector reads the case log, counts different customers per cause, and keeps one open ticket per cause. Run it in one place only, such as a worker process.

For Jira, add two statuses to the board: **Confirmed** and **Approved for agent**. People move tickets between them:

| Status | Set by | Effect |
|---|---|---|
| Open | Detector | Ticket exists, customers are not told anything |
| Confirmed | A person | The agent tells new matching customers it is a known problem |
| Approved for agent | A person | The coding agent runner may start |
| In review | Runner | A fix is proposed on a branch. On Jira the runner leaves a comment asking for the move |
| Done | An engineer | A new ticket is opened if the cause is flagged again |

If your board uses other names, pass `statusMap` to `jiraTracker`. For another tracker, implement `IssueTracker`. The Jira adapter has not been run against a live site yet, so try it on a test project first.

## 6. Set your own rules

The built-in rules are a starting point. A team changes them in a rules file, which is plain JSON, so a support lead can edit it without touching the SDK's code. Copy [`handoff.rules.example.json`](../handoff.rules.example.json) to `handoff.rules.json` and pass it to the agent and the detector:

```ts
import { loadRulesFile } from "./src/index.ts";

const rules = loadRulesFile("handoff.rules.json");
createSupportAgent({ /* ... */ rules });
createIssueDetector({ store, issues, rules });
```

In TypeScript you can pass the same shape as an object, or call `defineRules({ ... })`.

| Section | What it changes | Example |
|---|---|---|
| `product` | What the model is told it supports | `"a savings app"` |
| `causes` | Adds contact reasons, or changes built-in ones: who fixes it, urgency, whether one case is enough to flag it, whether it pauses withdrawals, whether a coding agent may try a fix | `"card.declined": { "label": "Card payment declined", "type": "product" }` |
| `rules` | Fixed rules that send a message straight to a person, by phrases or a regular expression | `{ "name": "complaint", "phrases": ["formal complaint", "my lawyer"], "cause": "complaint.formal" }` |
| `disable` | Turns built-in rules off by name | `["wants_person"]` |
| `guidance` | Plain sentences added to the model's instructions, for judgement calls a fixed rule cannot express | `"If the customer asks about tax, hand over."` |
| `replyGuards` | Extra checks that block a reply before it is sent | no investment advice |
| `thresholds` | When a cause is flagged, and how often the agent may ask for the same detail | `{ "flagThreshold": 20 }` |
| `texts` | What the customer is told. `{ref}` stands for the case reference | `"handedOver": "A colleague has this now. Reference: {ref}."` |

**Phrases** ignore case, match whole words only, and accept apostrophes written straight, curly or left out. `"my lawyer"` matches "My lawyer says" but not "my lawyers".

**A rule can pause withdrawals** with `"pauseWithdrawals": true`, or hand over a pausing cause without a pause with `false`. Left out, the cause decides.

**Order.** The two protective built-in rules, `account_takeover` and `fraud_report`, are checked first. Your rules come next, in the order you wrote them, then the other built-in rules. So a broad rule of yours cannot switch off a withdrawal pause by accident. To change a protective rule, turn it off under `disable` or write a rule with the same name. Either is reported as a warning.

**Check a file before it goes live.** A file with a mistake is refused whole, with every problem listed, so the agent never runs on half a file.

```bash
npm run rules -- check handoff.rules.json
npm run rules -- try handoff.rules.json "I want to make a formal complaint"
```

`check` prints the rules in the order they run, and anything worth a second look. `try` says which rule a message would hit, or that the model would decide. The demo and the test set take the same file: `npm run demo -- --rules handoff.rules.json` and `npm run eval -- --rules handoff.rules.json`.

**What a rules file cannot change.** These stay fixed in code:

- The agent has no way to lift a withdrawal pause, move money or change an account.
- The built-in reply checks always run: no asking for passwords, PINs, codes or seed phrases, no promises about money, no promised follow-ups. You can add checks, not remove them.
- An answer needs a help article, a check needs a lookup, and the agent must check before it asks.
- A rule that would match almost every message is refused.

Code-level options that are not in the file, such as turning off the second model call that verifies replies, go in `policy` on `createSupportAgent`.

## 7. Add a lookup or a journey

The agent's tools are a fixed list in [`src/agent.ts`](../src/agent.ts): `search_help`, `get_deposits` and `lookup_transaction`. There is no plug-in registry yet, so adding a lookup such as withdrawals means editing four places:

1. Add the method to a connector interface in `src/types.ts`.
2. Add a tool to `TOOLS` and a case to `runTool` in `src/agent.ts`.
3. If it reads the customer's account, add its name to `ACCOUNT_TOOLS` so it counts as a check.
4. Add the new causes and a guidance line about when to hand over to your rules file.

Then add test conversations for the journey to `evals/cases.json`.

## 8. Point the coding agent at your repository

[`agents/fixer.ts`](../agents/fixer.ts) is written for the sample app. To use it on your code, change `APP` (the folder the agent may edit) and `TEST_CMD` (how to run the tests) at the top of the file, and set `HANDOFF_CODING_AGENT_CMD` to your coding agent. The command receives the task on standard input and runs inside `APP`.

The runner keeps these rules whatever agent you use: a person must approve the ticket, only `APP` may change, a test must fail on the old code and pass on the new, and nothing is merged.

## Before real customers

This is a proof of concept. Before it replies to anyone real:

1. **Run it in shadow mode.** Call `agent.reply` on live conversations, log the result and send nothing. Compare its steps with what your support team did.
2. **Build a test set from your own tickets.** Replace `evals/cases.json` with anonymised past conversations and run `npm run eval`.
3. **Review data handling.** Customer messages and lookup results are sent to the model provider. Get that reviewed, and check what your connectors return.
4. **Replace the store.** SQLite on one machine is for the demo. Use your production database and add monitoring.
5. **Tune the safety rules** on real messages, in your rules file. They are keyword rules: they hand over some harmless messages and can miss unusual wording. Pay most attention to the takeover and scam rules, because a false match pauses a customer's withdrawals until a person lifts the pause.
