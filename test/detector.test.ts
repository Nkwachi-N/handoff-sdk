import { test } from "node:test";
import assert from "node:assert/strict";
import { accounts, addr, hash } from "../sample-app/src/index.ts";
import { createIssueDetector, createSupportAgent, demoConnectors, localTracker, redact, scriptedModel, Store } from "../src/index.ts";

function setup() {
  const store = new Store();
  const tracker = localTracker(store);
  const agent = createSupportAgent({ model: scriptedModel(), connectors: demoConnectors(store), store, issues: tracker });
  const detector = createIssueDetector({ store, issues: tracker, namesToRedact: () => accounts.map((a) => a.name) });
  const missingDeposit = async (n: number) => {
    const customer = `cus_${String(n).padStart(3, "0")}`;
    await agent.reply({ session: { customerId: customer }, conversationId: `c${n}`, message: "My USDT hasn't arrived." });
    return agent.reply({ session: { customerId: customer }, conversationId: `c${n}`, message: hash(n) });
  };
  return { store, tracker, agent, detector, missingDeposit };
}

const CAUSE = "deposit.confirmed_not_credited";

test("four customers do not create a ticket, the fifth does, and only one ticket exists", async () => {
  const { store, detector, missingDeposit } = setup();
  for (const n of [2, 3, 4, 5]) await missingDeposit(n);
  await detector.run();
  assert.equal(store.listIssues().length, 0);

  await missingDeposit(6);
  const flags = await detector.run();
  assert.equal(flags.find((f) => f.cause === CAUSE)?.action, "ticket_created");
  await detector.run();
  await detector.run();
  assert.equal(store.listIssues().length, 1);

  const { draft } = store.listIssues()[0];
  assert.equal(draft.customerCount, 5);
  assert.equal(draft.caseRefs.length, 5);
  assert.match(draft.pattern.join(" "), /only when letter case is ignored/);
});

test("one customer writing many times is counted once", async () => {
  const { store, agent, detector } = setup();
  for (let i = 0; i < 6; i++) {
    await agent.reply({ session: { customerId: "cus_002" }, conversationId: `repeat${i}`, message: "My USDT hasn't arrived." });
    await agent.reply({ session: { customerId: "cus_002" }, conversationId: `repeat${i}`, message: hash(2) });
  }
  await detector.run();
  assert.equal(store.listIssues().length, 0);
});

test("a sixth customer updates the same ticket", async () => {
  const { store, detector, missingDeposit } = setup();
  for (const n of [2, 3, 4, 5, 6]) await missingDeposit(n);
  await detector.run();
  await missingDeposit(7);
  const flags = await detector.run();
  assert.equal(flags.find((f) => f.cause === CAUSE)?.action, "ticket_updated");
  assert.equal(store.listIssues().length, 1);
  assert.equal(store.listIssues()[0].draft.customerCount, 6);
});

test("a serious cause is flagged after a single case", async () => {
  const { store, agent, detector } = setup();
  await agent.reply({ session: { customerId: "cus_010" }, conversationId: "dd", message: "I was debited twice for one withdrawal" });
  await detector.run();
  assert.equal(store.listIssues()[0].cause, "payment.double_debit");
});

test("known issue: after a person confirms the ticket, the next customer is told and linked", async () => {
  const { store, tracker, detector, missingDeposit } = setup();
  for (const n of [2, 3, 4, 5, 6]) await missingDeposit(n);
  await detector.run();
  const id = store.listIssues()[0].id;

  const before = await missingDeposit(7);
  assert.equal(before.knownIssue, undefined, "an unconfirmed ticket is not announced to customers");

  await tracker.setStatus(id, "confirmed");
  const { agent } = { agent: createSupportAgent({ model: scriptedModel(), connectors: demoConnectors(store), store, issues: tracker }) };
  await agent.reply({ session: { customerId: "cus_002" }, conversationId: "again", message: "My USDT hasn't arrived." });
  const after = await agent.reply({ session: { customerId: "cus_002" }, conversationId: "again", message: hash(2) });
  assert.equal(after.knownIssue, id);
  assert.match(after.reply, /known problem/);
  assert.ok(store.getIssue(id)!.caseRefs.includes(after.caseRef!));
});

test("tickets carry no names, emails, wallet addresses or hashes", async () => {
  const { store, tracker, detector, missingDeposit } = setup();
  for (const n of [2, 3, 4, 5, 6]) await missingDeposit(n);
  await detector.run();
  const text = (await tracker.get(store.listIssues()[0].id))!.text;
  assert.doesNotMatch(text, /0x[a-fA-F0-9]{40}/);
  assert.doesNotMatch(text, /@example\.com/);
  for (const a of accounts) assert.ok(!text.includes(a.name), `ticket contains ${a.name}`);
});

test("redact removes personal details", () => {
  const out = redact(`Tunde Bello (tunde.bello@example.com, +234 803 555 0101) sent to ${addr(2)} in ${hash(2)}`, ["Tunde Bello"]);
  assert.equal(out, "[customer] ([email], [phone number]) sent to [wallet address] in [transaction hash]");
});
