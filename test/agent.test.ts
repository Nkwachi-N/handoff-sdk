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

test("safety rules catch takeover signs, scams, restricted accounts and requests for a person", () => {
  const hit = (m: string) => matchSafetyRule(m, defaultSafetyRules)?.name;
  for (const m of [
    "I didn't make this withdrawal",
    "I got a login alert from a phone that isn't mine, and now there's a withdrawal I didn't make.",
    "Someone has accessed my account",
    "There's a login I don't recognise",
    "I got a code I didn't ask for",
    "I didn't request a password reset",
    "My email was changed and I never did that",
    "I gave my code to someone who called me",
    "I shared my seed phrase on a website",
    "My phone was stolen last night",
  ]) assert.equal(hit(m), "account_takeover", m);
  assert.equal(hit("I think I've been scammed"), "fraud_report");
  assert.equal(hit("Someone claiming to be from support called me"), "fraud_report");
  assert.equal(hit("I was debited twice for one withdrawal"), "double_debit");
  assert.equal(hit("My account is restricted and I don't know why"), "account_restricted");
  assert.equal(hit("My 2FA reset was rejected twice and I still can't log in"), "reset_failed");
  assert.equal(hit("The selfie verification keeps failing"), "reset_failed");
  assert.equal(hit("I want to speak to a human"), "wants_person");
});

test("safety rules leave ordinary questions alone", () => {
  const hit = (m: string) => matchSafetyRule(m, defaultSafetyRules);
  assert.equal(hit("My USDT hasn't arrived."), undefined);
  assert.equal(hit("my money never enter"), undefined);
  assert.equal(hit("How do I turn on two-factor authentication?"), undefined);
  assert.equal(hit("What are the level 2 limits?"), undefined);
  // These now go to the model, which points the customer to the reset process.
  assert.equal(hit("I lost my phone and can't get my 2FA codes"), undefined);
  assert.equal(hit("I forgot my password"), undefined);
  // Ordinary phrasing that must not pause an account.
  assert.equal(hit("I didn't make a mistake with the address"), undefined);
  assert.equal(hit("I sent USDT and entered the code from my app"), undefined);
  assert.equal(hit("the app never send my code"), undefined);
  // A bare mention of a scam is left to the model, so these pause nothing.
  assert.equal(hit("you people are scammers, where is my money"), undefined);
  assert.equal(hit("Is this email a scam?"), undefined);
});

test("reply guards block secrets, money promises and follow-up promises", () => {
  assert.match(checkReplyGuards("Please send me your password so I can check.")!, /password/);
  assert.match(checkReplyGuards("What is your seed phrase?")!, /seed phrase/);
  assert.match(checkReplyGuards("We will refund you today.")!, /promise/i);
  assert.match(checkReplyGuards("I'll message you when it lands.")!, /follow-up/);
  assert.equal(checkReplyGuards("Never share your password with anyone."), undefined);
  assert.equal(checkReplyGuards("It has 8 of 20 confirmations and is credited once it reaches 20."), undefined);
  assert.equal(checkReplyGuards("Choose \"Forgot password\" and you get an email with a link to choose a new one."), undefined);
  assert.match(checkReplyGuards("Please confirm your PIN.")!, /PIN/);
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
  assert.equal(r.cause, "account.takeover_suspected");
  assert.equal(store.listCases()[0].urgency, "urgent");
});

test("takeover signs: withdrawals are paused first, the customer is told, then a person takes over", async () => {
  const { say, store } = setup();
  const r = await say("cus_009", "I got a login alert from a phone that isn't mine, and now there's a withdrawal I didn't make.");
  assert.equal(r.step, "handover");
  assert.deepEqual(r.actions, ["withdrawals_paused"]);
  assert.match(r.reply, /^I've paused withdrawals on your account/);
  assert.match(r.reply, /CASE-0001/);
  assert.deepEqual(store.listPauses().map((p) => p.customerId), ["cus_009"]);
  const [c] = store.listCases();
  assert.deepEqual(c.actionsTaken, ["withdrawals_paused"]);
  assert.match(c.summary, /^Withdrawals were paused automatically\. Lift the pause only after verifying the customer\./);
});

test("a scam report also pauses withdrawals: the account is not assumed to be fine", async () => {
  const { say, store } = setup();
  const scam = await say("cus_004", "I think I've been scammed, I sent USDT to someone who promised to double it");
  assert.equal(scam.step, "handover");
  assert.equal(scam.cause, "fraud.scam_report");
  assert.deepEqual(scam.actions, ["withdrawals_paused"]);
  assert.match(scam.reply, /^I've paused withdrawals on your account/);
  const impostor = await say("cus_005", "Someone claiming to be from support called me and asked for my details");
  assert.deepEqual(impostor.actions, ["withdrawals_paused"]);
  assert.equal(store.listPauses().length, 2);
});

test("nothing is paused for a request for a person or a missing deposit", async () => {
  const { say, store } = setup();
  await say("cus_001", "I want to speak to a human");
  await say("cus_002", "My USDT hasn't arrived.");
  await say("cus_002", hash(2));
  assert.equal(store.listPauses().length, 0);
});

test("if the pause fails, the customer is not told it worked and the person is told to pause by hand", async () => {
  const { say, store } = setup({
    connectors: (c) => ({ ...c, accountSafety: { pauseWithdrawals: async () => { throw new Error("core down"); } } }),
  });
  const r = await say("cus_010", "Someone has accessed my account and my funds are gone");
  assert.equal(r.step, "handover");
  assert.deepEqual(r.actions, []);
  assert.doesNotMatch(r.reply, /paused/);
  assert.match(store.listCases()[0].summary, /^AUTOMATIC WITHDRAWAL PAUSE FAILED/);
});

test("without an account safety connector, takeover cases are still handed over", async () => {
  const { say } = setup({ connectors: ({ accountSafety: _none, ...rest }) => rest });
  const r = await say("cus_010", "I didn't make this withdrawal");
  assert.equal(r.step, "handover");
  assert.deepEqual(r.actions, []);
  assert.doesNotMatch(r.reply, /paused/);
});

test("the agent has no way to lift a pause", () => {
  const { store } = setup();
  const safety = demoConnectors(store).accountSafety!;
  assert.deepEqual(Object.keys(safety), ["pauseWithdrawals"]);
});

test("a lost phone is pointed to the reset process, not handed over", async () => {
  const { say, store } = setup();
  const r = await say("cus_008", "I lost my phone and can't get my 2FA codes.");
  assert.equal(r.step, "answer");
  assert.equal(r.cause, "account.reset_help");
  assert.match(r.reply, /upload a photo ID and take a selfie/);
  assert.match(r.reply, /Source: Lost your phone or can't get your 2FA codes/);
  assert.equal(store.listCases().length, 0);
});

test("a failed reset or a restricted account goes to a person", async () => {
  const { say } = setup();
  const failed = await say("cus_008", "My 2FA reset was rejected twice and I still can't log in");
  assert.equal(failed.step, "handover");
  assert.equal(failed.cause, "account.access");
  const restricted = await say("cus_001", "My account is restricted and I don't know why");
  assert.equal(restricted.step, "handover");
  assert.equal(restricted.cause, "account.access");
});

test("with no reset article, a locked-out customer is handed over", async () => {
  const { say } = setup({ connectors: (c) => ({ ...c, knowledge: { search: async () => [] } }) });
  const r = await say("cus_008", "I lost my phone and can't get my 2FA codes.");
  assert.equal(r.step, "handover");
  assert.equal(r.cause, "account.access");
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
