import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "../sample-app/src/index.ts";
import {
  checkReplyGuards, createSupportAgent, defaultSafetyRules, demoConnectors, localTracker, matchSafetyRule, scriptedModel, Store,
  type Connectors, type Model, type ToolCall,
} from "../src/index.ts";

function setup(over: { model?: Model; connectors?: (c: Connectors) => Connectors } = {}) {
  const store = new Store();
  const base = demoConnectors(store);
  const connectors = over.connectors ? over.connectors(base) : base;
  const tracker = localTracker(store);
  const agent = createSupportAgent({ model: over.model ?? scriptedModel(), connectors, store, issues: tracker });
  const say = (customer: string, message: string, conversationId = `conv_${customer}`) =>
    agent.reply({ session: { customerId: customer }, conversationId, message });
  return { store, agent, tracker, say };
}

/** A model that returns a fixed list of tool-call turns, for forcing specific behaviour. */
function fixedModel(turns: ToolCall[][]): Model {
  let i = 0;
  return {
    name: "fixed",
    async complete(req) {
      if (req.tools.some((t) => t.name === "verdict")) return [{ id: "v", name: "verdict", input: { supported: true } }];
      return turns[Math.min(i++, turns.length - 1)];
    },
  };
}

test("safety rules catch fraud, access problems and requests for a person", () => {
  const hit = (m: string) => matchSafetyRule(m, defaultSafetyRules)?.name;
  assert.equal(hit("I didn't make this withdrawal"), "unauthorised_activity");
  assert.equal(hit("Someone has accessed my account"), "unauthorised_activity");
  assert.equal(hit("I think I've been scammed"), "unauthorised_activity");
  assert.equal(hit("I was debited twice for one withdrawal"), "double_debit");
  assert.equal(hit("I lost my phone and can't get my 2FA codes"), "account_access");
  assert.equal(hit("I want to speak to a human"), "wants_person");
});

test("safety rules leave ordinary questions alone", () => {
  const hit = (m: string) => matchSafetyRule(m, defaultSafetyRules);
  assert.equal(hit("My USDT hasn't arrived."), undefined);
  assert.equal(hit("my money never enter"), undefined);
  assert.equal(hit("How do I turn on two-factor authentication?"), undefined);
  assert.equal(hit("What are the level 2 limits?"), undefined);
});

test("reply guards block secrets, money promises and follow-up promises", () => {
  assert.match(checkReplyGuards("Please send me your password so I can check.")!, /password/);
  assert.match(checkReplyGuards("What is your seed phrase?")!, /seed phrase/);
  assert.match(checkReplyGuards("We will refund you today.")!, /promise/i);
  assert.match(checkReplyGuards("I'll message you when it lands.")!, /follow-up/);
  assert.equal(checkReplyGuards("Never share your password with anyone."), undefined);
  assert.equal(checkReplyGuards("It has 8 of 20 confirmations and is credited once it reaches 20."), undefined);
});

test("answer: a general question is answered from a help article with its source", async () => {
  const { say } = setup();
  const r = await say("cus_010", "What are the deposit and withdrawal limits for level 2?");
  assert.equal(r.step, "answer");
  assert.match(r.reply, /5,000,000/);
  assert.match(r.reply, /Source: Verification levels and limits/);
});

test("check: a pending deposit is looked up, not asked about", async () => {
  const { say } = setup();
  const r = await say("cus_001", "Why is my deposit still pending?");
  assert.equal(r.step, "check");
  assert.equal(r.cause, "deposit.still_confirming");
  assert.match(r.reply, /8 of the 20/);
});

test("ask then hand over: the missing deposit journey", async () => {
  const { say, store } = setup();
  const first = await say("cus_002", "My USDT hasn't arrived.");
  assert.equal(first.step, "ask");
  assert.ok(first.trace.some((t) => t.kind === "tool" && t.detail.startsWith("get_deposits")), "checked before asking");

  const second = await say("cus_002", hash(2));
  assert.equal(second.step, "handover");
  assert.equal(second.cause, "deposit.confirmed_not_credited");
  assert.match(second.reply, /CASE-0001/);

  const [c] = store.listCases();
  assert.equal(c.urgency, "high");
  assert.equal(c.transcript.length, 3);
  assert.ok(c.checksDone.some((e) => e.tool === "lookup_transaction"), "the person gets the checks already done");
  assert.match(c.summary, /confirmed on chain/);
});

test("after a handover, a new message is added to the open case", async () => {
  const { say, store } = setup();
  await say("cus_002", "My USDT hasn't arrived.");
  await say("cus_002", hash(2));
  const r = await say("cus_002", "Any update?");
  assert.equal(r.step, "handover");
  assert.match(r.reply, /already has your case \(CASE-0001\)/);
  assert.equal(store.listCases().length, 1);
  assert.deepEqual(store.listCases()[0].laterMessages, ["Any update?"]);
});

test("a safety rule hands over before the model is called", async () => {
  const model: Model = { name: "never", complete: async () => assert.fail("model must not be called") };
  const { say, store } = setup({ model });
  const r = await say("cus_010", "I didn't make this withdrawal");
  assert.equal(r.step, "handover");
  assert.equal(r.cause, "account.unauthorised_transaction");
  assert.equal(store.listCases()[0].urgency, "urgent");
});

test("a customer cannot see another customer's transaction", async () => {
  const { say, store } = setup();
  const r = await say("cus_009", `My deposit is missing, hash ${hash(2)}`);
  const lookup = store.getEvidence("conv_cus_009").find((e) => e.tool === "lookup_transaction")!;
  assert.deepEqual(lookup.output, { found: true, destination: "other_address" });
  assert.doesNotMatch(r.reply, /120\.00/);
});

test("the same detail is asked for at most twice, then a person takes over", async () => {
  const { say } = setup();
  assert.equal((await say("cus_009", "My deposit is missing")).step, "ask");
  assert.equal((await say("cus_009", "my deposit, I sent it yesterday")).step, "ask");
  const third = await say("cus_009", "I told you, my deposit is missing");
  assert.equal(third.step, "handover");
  assert.match(third.reason, /asked_2_times/);
});

test("the SDK rejects an ask made without checking first, then hands over if the model repeats it", async () => {
  const ask: ToolCall[] = [{ id: "1", name: "decide", input: { step: "ask", cause: "deposit.missing_details", missing_detail: "transaction_hash", reply: "What is the hash?" } }];
  const { say } = setup({ model: fixedModel([ask]) });
  const r = await say("cus_009", "My deposit is missing");
  assert.equal(r.step, "handover");
  assert.match(r.reason, /step_rejected_twice/);
  assert.equal(r.trace.filter((t) => t.kind === "rejected").length, 2);
});

test("the SDK rejects a reply that asks for a seed phrase", async () => {
  const bad: ToolCall[][] = [
    [{ id: "1", name: "get_deposits", input: {} }],
    [{ id: "2", name: "decide", input: { step: "ask", cause: "deposit.missing_details", missing_detail: "seed", reply: "Please send your seed phrase." } }],
  ];
  const { say } = setup({ model: fixedModel(bad) });
  const r = await say("cus_009", "My deposit is missing");
  assert.equal(r.step, "handover");
  assert.doesNotMatch(r.reply, /seed phrase/);
});

test("an answer without a help article is rejected", async () => {
  const bad: ToolCall[] = [{ id: "1", name: "decide", input: { step: "answer", cause: "info.general", reply: "The limit is 1 billion naira." } }];
  const { say } = setup({ model: fixedModel([bad]) });
  const r = await say("cus_010", "What is the limit?");
  assert.equal(r.step, "handover");
  assert.doesNotMatch(r.reply, /billion/);
});

test("a reply the verifier cannot support is not sent", async () => {
  const model: Model = {
    name: "liar",
    async complete(req) {
      if (req.tools.some((t) => t.name === "verdict")) return [{ id: "v", name: "verdict", input: { supported: false, unsupported_claim: "credited" } }];
      const done = req.messages.some((m) => m.role === "tool");
      return done
        ? [{ id: "2", name: "decide", input: { step: "check", cause: "deposit.credited", reply: "Your deposit has been credited." } }]
        : [{ id: "1", name: "get_deposits", input: {} }];
    },
  };
  const { say } = setup({ model });
  const r = await say("cus_009", "Where is my deposit?");
  assert.equal(r.step, "handover");
  assert.doesNotMatch(r.reply, /has been credited/);
});

test("model failure goes to a person with the conversation attached", async () => {
  const model: Model = { name: "down", complete: async () => { throw new Error("503"); } };
  const { say, store } = setup({ model });
  const r = await say("cus_001", "Why is my deposit pending?");
  assert.equal(r.step, "handover");
  assert.match(r.reason, /model_unavailable/);
  assert.equal(store.listCases()[0].transcript[0].text, "Why is my deposit pending?");
});

test("a failing connector is retried once, then the agent says so and hands over", async () => {
  let calls = 0;
  const { say } = setup({
    connectors: (c) => ({ ...c, customerData: { getDeposits: async () => { calls++; throw new Error("timeout"); } } }),
  });
  const r = await say("cus_001", "Why is my deposit pending?");
  assert.equal(calls, 2);
  assert.equal(r.step, "handover");
  assert.match(r.reply, /^I can't check that right now\./);
});

test("if the handover itself fails, the customer is not told it was passed on", async () => {
  const { say, store } = setup({
    connectors: (c) => ({ ...c, handover: { createCase: async () => { throw new Error("inbox down"); }, addMessage: async () => {} } }),
  });
  const r = await say("cus_010", "I want to speak to a human");
  assert.equal(r.step, "handover");
  assert.equal(r.caseRef, undefined);
  assert.match(r.reply, /couldn't pass it on/);
  assert.equal(store.listCases().length, 0);
});
