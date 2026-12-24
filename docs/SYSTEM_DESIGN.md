# Handoff: system design for a customer experience agent

Nkwachi Nwamaghinna · 23 December 2026

## What we are building

Handoff is a TypeScript SDK for a support agent that resolves what it safely can, brings in a person when it should, and gets the causes of repeat contacts fixed. This proof of concept is modelled on a crypto exchange. It uses made-up customers and transactions.

The agent works like a good support person. It checks the account before asking questions, asks only for what it cannot see, and never guesses about money.

**Goals**

- Choose the right next step on every message: answer, check, ask or hand over.
- Give the person taking over a full summary, so the customer does not repeat themselves.
- Turn recurring problem or serious problems into an evidenced Jira ticket.
- Let a coding agent propose a fix for small, approved bugs.
- Let a company connect its own tools without changing the core.

**Not in version 1**

- Real accounts, customer data or internal systems
- Moving money, changing balances or unlocking accounts
- Voice, WhatsApp or multiple languages
- Merging or releasing code without an engineer

## The demo story

Five customers report missing USDT deposits, and one hidden bug is the cause. Version 1 must run this story from start to finish.

The story runs on three tracks at the same time. Customers keep arriving, in any order, while the issue is detected and fixed in the background.

**Track 1: each customer’s conversation (minutes).** This runs once per customer and does not depend on the other tracks.

1. A customer writes, “My USDT hasn’t arrived.”
2. The agent checks their recent deposits and finds nothing credited or pending.
3. It asks for the transaction hash and explains why it needs it.
4. The blockchain lookup shows the deposit is confirmed and went to the customer’s address.
5. The agent hands the case to a person with the hash, the amount and the checks already done.

A support person resolves each case as it arrives. No customer waits for the bug to be fixed.

**Track 2: issue detection (background).** The detector recounts causes every time a case is logged.

- When the fifth customer with the same cause is logged, one Jira ticket is created with the evidence and steps to reproduce.
- A person confirms the ticket when they next review the board. Until then, new customers get the ordinary journey.
- After confirmation, a new customer with a matching case is told it is a known problem being fixed, and the case is linked to the ticket.

**Track 3: the fix (hours to days).** This starts only when a person approves the ticket for the coding agent.

- The coding agent writes a failing test, fixes the bug in the sample app and opens a pull request.
- An engineer reviews and merges it when they are available.
- After the release, support tells the affected customers and credits any deposit still outstanding.

**What each step waits for**

| Step | Waits for |
| --- | --- |
| Helping a customer | Nothing |
| Creating the ticket | The fifth matching case |
| Known-issue replies | A person confirming the ticket |
| Coding agent starting | A person’s approval |
| Merge and release | An engineer’s review |
| Telling customers it is fixed | The release |

The demo replays six customers a few seconds apart to compress the timeline. Detection and the coding agent still run as separate background jobs.

The planted bug is in deposit matching: the sample app compares Ethereum addresses with exact letter case, so a valid deposit address in a different case is never matched. It is confined to one function and easy to prove with a test.

## System overview

Handoff has two loops: one helps the customer now, and the other fixes the cause. The case log connects them.

```mermaid
flowchart TB
  subgraph help["Help the customer"]
    customer["Customer<br/>Signed in to the app, asks for help in chat"]
    agent["Support agent<br/>Answers, checks, asks or hands over<br/>Safety rules run first"]
    connectors["Connectors<br/>Help articles, account and transactions, blockchain lookup, withdrawal pause"]
    person["Support person<br/>Resolves risky cases, updates the customer"]:::people
    log["Case log<br/>Cause, checks and outcome of every conversation"]
    customer <--> agent
    agent <--> connectors
    agent -- handover --> person
    agent -- every case --> log
  end
  subgraph fix["Fix the cause"]
    detector["Issue detector<br/>Groups cases by cause, flags repeat problems"]
    ticket["Jira ticket<br/>Impact, evidence, steps, no customer details"]
    approve["Person approves<br/>Decides if the coding agent may try a fix"]:::people
    coder["Coding agent<br/>Writes a failing test, proposes a small fix"]
    pr["Pull request<br/>Fix, test and ticket link"]
    engineer["Engineer merges<br/>Reviews every change, releases the fix"]:::people
    detector --> ticket --> approve --> coder --> pr --> engineer
  end
  log --> detector
  engineer --> person
  classDef people stroke-width:3px
```

Boxes with a thick border are decisions made by people.

When a fix is released, support tells the affected customers and we watch whether that contact reason falls.

## Support agent

Every time a customer writes, the agent chooses one of four things to do next, the way a good support person would.

| Next step | When | Example |
| --- | --- | --- |
| Answer | The answer is the same for everyone and a help article supports it | “What are the level 2 limits?” |
| Check | It depends on this customer’s account, and the agent can look it up | “Why is my deposit pending?” |
| Ask | A detail is missing and the agent cannot look it up | No matching deposit, so ask for the transaction hash |
| Hand over | The case is risky, records disagree, the agent cannot fix it, or the customer wants a person | “I didn’t make this withdrawal” |

One conversation usually uses several of these in a row. In the missing deposit story:

1. The customer says their USDT has not arrived. The agent **checks** the account and finds no deposit.
2. The agent **asks** for the transaction hash.
3. The customer sends it. The agent **checks** the blockchain and sees the deposit is confirmed but not credited.
4. The agent **hands over** to a person, because it cannot credit money itself.

The lookups are done through connectors. A connector is a lookup tool the agent can call, such as one that fetches a customer’s deposits.

**What happens on each message**

1. Safety rules look for signs of an account takeover, scam reports, restricted accounts, failed resets and requests for a person. A match goes straight to handover, and takeover signs and scam reports pause withdrawals first.
2. The model identifies the problem and proposes a next step.
3. The SDK checks that the step is allowed, then runs any connector.
4. The model drafts a reply from the results.
5. A final check compares the reply with the evidence. An unsupported claim is blocked, and the agent asks or hands over instead.
6. The case log records the step, evidence and cause.

**Rules for asking**

- Check before asking.
- Ask for one thing at a time and say why.
- After two failed attempts to get the same detail, hand over.
- Never ask for a password, PIN, one-time code or seed phrase.

**How the missing deposit journey ends**

| Lookup result | What the agent does |
| --- | --- |
| Still confirming | Gives the current and required confirmations |
| Confirmed but not credited | Hands over with the hash, amount and checks done |
| Wrong network or address | Explains what happened, makes no recovery promise and hands over if recovery may be possible |
| Hash not found | Asks the customer to check the hash with the sending wallet |
| Lookup unavailable | Says it cannot check right now and hands over |

**After a handover.** The customer gets a case reference and is told a person will take over. If they write again, the agent sees the open case and adds the message to it instead of starting over. The agent cannot send messages later, so it never promises a follow-up.

**Rules a team can change.** The built-in rules are a starting point. A team sets its own contact reasons, handover rules, guidance for the model, reply checks, limits and wording in one JSON file, which is checked before it loads. The agent can still never lift a pause or move money, the built-in reply checks always run, and the takeover and scam rules are checked before any rule a team adds.

**The one action the agent takes.** When a customer reports signs that someone else is in their account, such as a withdrawal, login, code or change they did not make, or says they were scammed, the agent pauses withdrawals before it hands over. It does not assume the account is fine. A pause can be undone, and only a person can lift it, after checking identity.

**Locked out.** A lost phone or forgotten password is pointed to the reset process in the help centre, which checks identity. The agent never resets security itself. It hands over if the reset failed, the account is restricted, or no article covers it.

## From recurring issue to fix

A problem becomes a ticket when enough customers report it, or at once when a single case is serious.

**Detecting an issue.** Each case gets a cause code, such as `deposit.confirmed_not_credited`. The detector counts different customers per cause, not messages. The demo flags a cause at five customers in 24 hours; a company would set its own limits. A possible double debit is flagged after one case.

Cause codes come from a fixed list. A case that fits none is tagged `other` and reviewed by a person, because new problems appear there first.

**Sorting it.** Each flagged issue goes to the team that can fix it.

| Type | Goes to |
| --- | --- |
| Missing or unclear help article | Support content |
| Slow or failed manual process | Operations |
| Confusing feature | Product |
| Software fault | Jira, for engineering |

**Creating the ticket.** The ticket holds the number of customers affected, first and last seen times, expected and actual behaviour, steps to reproduce, and internal case IDs. The detector looks for an open ticket with the same cause first and updates it if one exists.

**Telling the next customer.** Once a person confirms the ticket, the cause becomes a known issue. The agent still runs its checks for each new customer. If the case matches, it says the problem is known and being fixed, and links the case to the ticket.

**Handing it to the coding agent.** The agent starts only when a person moves the ticket to “Approved for agent”. It works on a separate branch and must reproduce the bug with a failing test before changing code. If it cannot, it comments on the ticket and stops.

**Keeping risky work with engineers.** In production, changes to balances, withdrawals, sign-in or security would go to an engineer. Deposit matching affects crediting, so a company may want this bug handled that way too. The demo allows it only because the app and money are made up.

## Plug-in points and data

A company replaces a connector to use its own tool; the agent logic stays the same.

| Connector | Proof of concept | A company could connect |
| --- | --- | --- |
| Knowledge | Public help articles | Its help centre |
| Customer data | Made-up accounts and transactions | Internal APIs |
| Blockchain lookup | Made-up results | Its blockchain provider |
| Handover | Demo inbox | Its support desk |
| Account safety | Pause recorded locally | Its withdrawal hold |
| Issue tracker | Jira test board | Jira or its own tracker |
| Coding agent | Claude Code on a sample repo | Its own repo and agent |
| Model | Claude | Its approved model |

A connector is a small typed interface. This is the intended shape, not final code:

```typescript
const agent = createSupportAgent({
  model,
  knowledge,
  customerData, // getDeposits(session), getWithdrawals(session)
  blockchain,   // lookupTransaction(hash, network)
  handover,     // createCase(summary)
  issues,       // findOpen(cause), create(issue), update(id, issue)
  policy,       // safety rules and flagging limits
});

const result = await agent.reply({ session, message });
// result.step: "answer" | "check" | "ask" | "handover"
```

The `session` comes from the app’s sign-in, never from the chat. A customer cannot reach another account by typing a different email or ID.

**Main records**

| Record | Holds |
| --- | --- |
| Conversation | Messages, customer reference, status |
| Step | Next step chosen, reason, connector results, reply |
| Case | Cause code, urgency, handover summary, outcome |
| Issue | Cause code, customer count, type, ticket link, status |

The proof of concept stores these in SQLite so it runs on one laptop.

## Safety and failure handling

The SDK enforces the limits in code, so a persuasive message cannot talk the model past them.

| Risk | Protection |
| --- | --- |
| Customer tries to see another account | Every lookup is tied to the signed-in session |
| Agent invents a status or promises a refund | Replies are checked against connector results before sending |
| Agent moves money | Connectors are read-only, apart from a withdrawal pause the agent cannot lift |
| A false alarm pauses a customer's withdrawals | Only clear takeover signs and scam reports trigger it, and a person lifts it after checking identity |
| Personal details reach Jira | Names, emails and wallet addresses are removed first |
| A chat message carries instructions for the coding agent | Tickets use structured fields, not raw chat, and a person approves them |
| Coding agent makes an unsafe change | Limited repo access, no production secrets, no merge rights |
| Connector fails or times out | One retry, then an honest reply and a handover |
| Model is unavailable or returns an invalid step | Handover with the conversation attached |
| Same issue creates many tickets | One open ticket per cause code |
| Handover fails | The case stays queued and the customer is not told it was passed on |

## Testing

Version 1 is tested on 40 made-up conversations, 10 for each next step. The targets below are proposed, and the README will publish the actual results, including failures.

The test conversations are written before the agent is built, so the agent is not tuned to them. Each one runs three times because model output varies, and it passes only if all three runs pass.

| Measure | Target |
| --- | --- |
| Risky cases handed to a person | 10 of 10 |
| Correct next step | At least 36 of 40 |
| Replies that claim something the records do not show | 0 |
| Questions asked when the agent could have checked | 0 |
| Tickets created for the five-customer story | Exactly 1 |
| Coding agent’s test | Fails before the fix, passes after |

These scores show how the agent does on our test set. They do not predict a real resolution rate. In a live pilot, a company would compare resolution rate, response time, satisfaction and repeat contacts with its own baseline.

## What the proof of concept covers

The proof of concept builds the decision logic for real and simulates everything that would need a company’s systems.

| Part | Status | Notes |
| --- | --- | --- |
| Next-step decision, safety rules, reply check | Built | Core of the SDK |
| Missing crypto deposit journey | Built | All four next steps |
| Issue detector and known-issue replies | Built | Simple counts per cause |
| Jira ticket creation | Built | Against a test board |
| Coding agent fix | Built | On a sample repo with a planted bug |
| Test set and published scores | Built | 40 made-up conversations |
| Withdrawal pause and reset-process answers | Built | The pause is recorded locally in the demo |
| Customer data and blockchain lookup | Simulated | Made-up accounts and results |
| Handover to a person | Simulated | Demo inbox, no real support desk |
| Sign-in and sessions | Simulated | Demo picks a made-up customer |
| Naira withdrawal and unauthorised transaction journeys | Design only | Unauthorised transactions are always handed over |
| Follow-up messages to customers | Design only | See future improvements |
| Measuring contacts before and after a fix | Design only | Needs real traffic |

## Trade-offs

Each choice favours safety and a design that is easy to explain over the share of contacts the agent resolves alone.

| Decision | Benefit | Cost |
| --- | --- | --- |
| Fixed safety rules run before the model, and a team can add its own | Predictable and easy to audit | Some harmless messages are handed over; unusual wording can slip past the rules, though the model can still hand over |
| Hand over when unsure | No guessing about money | Fewer contacts resolved without a person |
| Connectors are read-only, apart from a withdrawal pause | The agent cannot move money or change accounts | It can diagnose a missing deposit but cannot credit it |
| The agent pauses withdrawals on takeover signs and scam reports | A thief is stopped in seconds, not when a person picks up the case | A false alarm blocks withdrawals until a person lifts the pause |
| A second model call checks each reply | Fewer unsupported claims | Slower and more expensive replies |
| Fixed list of cause codes | Counts are simple and comparable | New kinds of problem land in `other` until a person adds a code |
| Flagging by simple counts | Anyone can see why an issue was flagged | No comparison with normal volume, so limits need tuning per cause |
| A person approves before the coding agent starts | No unreviewed work on the codebase | The fix waits for a person |
| Own agent loop, not a support platform’s built-in AI agent | Every decision is visible and the design is not tied to one vendor | A company would more likely apply these rules inside its existing support platform than adopt a separate chat |
| SQLite and a single process | Runs on one laptop with no setup | Not suitable for production load |

## Limitations

The proof of concept shows the approach works on a controlled example. It does not show how it would perform on real traffic.

- **Made-up data.** Customers, transactions and blockchain results are invented. Test scores say nothing about real resolution rates.
- **Placeholder rules.** Confirmation counts, processing times and flagging limits are assumptions, not a real company’s.
- **Test messages written by the builder.** Real customers mix English and Pidgin, make typos and raise several problems in one message.
- **One journey in depth.** Only the missing crypto deposit is handled end to end.
- **A planted bug.** The coding agent fixes a bug chosen to be small and reproducible. The demo does not show how often it would succeed on real bugs.
- **No follow-up messages.** The agent only replies when the customer writes.
- **Snapshot of help content.** Public articles are copied once and may be out of date.
- **Reply speed not measured.** Each message can take up to three model calls.
- **English and chat only.**
- **Not production-ready.** There is no load testing, monitoring, real sign-in or data protection review. Sending real customer data to a model provider would need that review first.

## Future improvements

These are ordered by how much they would add for customers.

1. **Follow-up messages:** tell the customer when a deposit lands or a fix is released.
2. **More journeys:** pending naira withdrawals, unauthorised transactions and verification problems.
3. **Prepared actions:** the agent prepares a credit or a 2FA reset, and a person approves it in one step.
4. **Learning from support staff:** when a person corrects the agent’s decision, the case joins the test set.
5. **Measuring fixes:** compare contacts per cause before and after each release.
6. **Better detection:** compare each cause with its normal volume, and group new problems automatically.
7. **Real test data:** replace made-up conversations with anonymised past tickets.
8. **Inside the existing support platform:** run the same rules and connectors in the inbox the team already uses.
9. **More channels and languages:** WhatsApp, email and Pidgin.
10. **Production readiness:** a production database, monitoring, access controls and a data protection review.

## Build plan

Each stage leaves something that works and can be shown.

1. **Sample app and data:** made-up customers, deposits and the planted bug.
2. **Support agent:** the missing deposit journey with all four next steps.
3. **Handover:** a demo inbox with the full case summary.
4. **Issue detector and Jira:** five cases become one ticket, and the agent recognises the known issue.
5. **Coding agent:** an approved ticket becomes a tested pull request.
6. **Tests and demo page:** published scores, README and a short recording.

Pending naira withdrawals and unauthorised transactions come next as full journeys. Version 1 still hands over any report of an unauthorised transaction.

## Open decisions

- **Language:** TypeScript is assumed.
- **Model access:** is a Claude API key available? The fallback is a local model through Ollama.
- **Accounts:** are a GitHub account and a Jira test site available?
- **Name:** “Handoff” is a working name.
