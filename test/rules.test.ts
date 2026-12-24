import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "../sample-app/src/index.ts";
import {
  createIssueDetector, createSupportAgent, defineRules, demoConnectors, explainMatch, loadRulesFile, localTracker, scriptedModel, Store,
  type Model, type RulesConfig, type ToolCall,
} from "../src/index.ts";

function setup(rules: RulesConfig, model: Model = scriptedModel()) {
  const store = new Store();
  const tracker = localTracker(store);
  const compiled = defineRules(rules);
  const agent = createSupportAgent({ model, connectors: demoConnectors(store), store, issues: tracker, rules: compiled });
  const detector = createIssueDetector({ store, issues: tracker, rules: compiled });
  const say = (customer: string, message: string, conversationId = `conv_${customer}`) =>
    agent.reply({ session: { customerId: customer }, conversationId, message });
  return { store, agent, detector, say, compiled };
}

test("with no rules given, the built-in behaviour is unchanged", async () => {
  const { say, compiled } = setup({});
  assert.equal(compiled.policy.safetyRules.length, 6);
  assert.deepEqual(compiled.warnings, []);
  assert.equal((await say("cus_010", "I didn't make this withdrawal")).cause, "account.takeover_suspected");
});

test("a team can add its own rule and its own cause", async () => {
  const { say, store } = setup({
    causes: { "complaint.formal": { label: "Formal complaint", type: "operations", urgency: "high" } },
    rules: [{ name: "complaint", phrases: ["formal complaint", "my lawyer"], cause: "complaint.formal" }],
  });
  const r = await say("cus_001", "I want to make a Formal  Complaint about this");
  assert.equal(r.step, "handover");
  assert.equal(r.cause, "complaint.formal");
  assert.match(r.reason, /safety_rule: complaint/);
  assert.equal(store.listCases()[0].urgency, "high", "urgency comes from the cause when the rule gives none");
  assert.deepEqual(r.actions, []);
});

test("phrases match whole words only, with or without apostrophes", () => {
  const rules = defineRules({ rules: [{ name: "r", phrases: ["my lawyer", "can't trade"], cause: "other" }] });
  const hit = (m: string) => explainMatch(rules, m)?.rule;
  assert.equal(hit("I will call my lawyer."), "r");
  assert.equal(hit("my lawyers"), undefined);
  assert.equal(hit("I cant trade"), "r");
  assert.equal(hit("I can\u2019t trade today"), "r");
});

test("a team's rule can pause withdrawals", async () => {
  const { say, store } = setup({
    rules: [{ name: "card_lost", phrases: ["lost my card"], cause: "other", urgency: "urgent", pauseWithdrawals: true }],
  });
  const r = await say("cus_003", "I lost my card on the bus");
  assert.match(r.reason, /safety_rule: card_lost/);
  assert.deepEqual(r.actions, ["withdrawals_paused"]);
  assert.equal(store.listPauses().length, 1);
});

test("a team's rule cannot shadow the protective built-in rules by accident", async () => {
  const { say, compiled } = setup({
    rules: [{ name: "any_withdrawal", phrases: ["withdrawal"], cause: "other" }],
  });
  assert.deepEqual(compiled.policy.safetyRules.slice(0, 3).map((r) => r.name), ["account_takeover", "fraud_report", "any_withdrawal"]);
  const r = await say("cus_010", "I didn't make this withdrawal");
  assert.equal(r.cause, "account.takeover_suspected");
  assert.deepEqual(r.actions, ["withdrawals_paused"]);
  assert.match((await say("cus_001", "How long does a withdrawal take?")).reason, /any_withdrawal/);
});

test("a rule can hand over a pausing cause without pausing", async () => {
  const { say, store } = setup({
    rules: [{ name: "suspicious_email", phrases: ["suspicious email"], cause: "fraud.scam_report", pauseWithdrawals: false }],
  });
  const r = await say("cus_003", "I got a suspicious email, is it from you?");
  assert.equal(r.cause, "fraud.scam_report");
  assert.deepEqual(r.actions, []);
  assert.equal(store.listPauses().length, 0);
});

test("a built-in rule can be turned off, and turning off a protective one is flagged", async () => {
  const model: Model = { name: "probe", complete: async () => [{ id: "1", name: "decide", input: { step: "handover", cause: "other", summary: "model decided" } }] };
  const { say, compiled } = setup({ disable: ["wants_person", "fraud_report"] }, model);
  const r = await say("cus_001", "I want to speak to a human");
  assert.equal(r.reason, "agent_decision", "with the rule off, the model decides");
  assert.equal(compiled.warnings.length, 1);
  assert.match(compiled.warnings[0], /fraud_report/);
});

test("a team's rule with a built-in name replaces that rule", () => {
  const rules = defineRules({ rules: [{ name: "wants_person", phrases: ["get me a manager"], cause: "wants_person" }] });
  assert.equal(rules.policy.safetyRules.filter((r) => r.name === "wants_person").length, 1);
  assert.deepEqual(rules.warnings, [], "replacing an ordinary rule needs no warning");
  assert.equal(defineRules({ rules: [{ name: "fraud_report", phrases: ["scammed"], cause: "fraud.scam_report" }] }).warnings.length, 1);
  assert.equal(explainMatch(rules, "get me a manager")?.rule, "wants_person");
  assert.equal(explainMatch(rules, "I want to speak to a human"), null);
});

test("a cause can be changed so it no longer pauses, with a warning", async () => {
  const { say, compiled } = setup({
    causes: { "fraud.scam_report": { label: "Scam report", type: "operations", urgency: "urgent", pauseWithdrawals: false } },
  });
  const r = await say("cus_004", "I think I've been scammed");
  assert.equal(r.step, "handover");
  assert.deepEqual(r.actions, []);
  assert.match(compiled.warnings.join(" "), /no longer pauses withdrawals/);
});

test("guidance and the product reach the model, and custom causes are offered to it", async () => {
  let seen = "", causes: string[] = [];
  const model: Model = {
    name: "probe",
    async complete(req) {
      seen = req.system;
      causes = (req.tools.find((t) => t.name === "decide")!.input_schema as any).properties.cause.enum;
      return [{ id: "1", name: "decide", input: { step: "handover", cause: "card.declined", summary: "card declined at a shop" } }];
    },
  };
  const { say } = setup({
    product: "a savings app",
    causes: { "card.declined": { label: "Card declined", type: "product" } },
    guidance: ["If the customer asks about tax, hand over."],
  }, model);
  const r = await say("cus_001", "My card keeps getting declined");
  assert.match(seen, /support agent for a savings app/);
  assert.match(seen, /Rules set by this team[\s\S]*- If the customer asks about tax, hand over\./);
  assert.ok(causes.includes("card.declined"));
  assert.equal(r.cause, "card.declined", "a custom cause chosen by the model is kept");
});

test("an extra reply check blocks a reply, and the built-in checks still run", async () => {
  const advice: ToolCall[][] = [
    [{ id: "1", name: "get_deposits", input: {} }],
    [{ id: "2", name: "decide", input: { step: "check", cause: "deposit.credited", reply: "It arrived. I recommend you buy more now." } }],
  ];
  let i = 0;
  const model: Model = {
    name: "advisor",
    async complete(req) {
      if (req.tools.some((t) => t.name === "verdict")) return [{ id: "v", name: "verdict", input: { supported: true } }];
      return advice[Math.min(i++, 1)];
    },
  };
  const { say } = setup({
    replyGuards: [{ name: "no_advice", pattern: "\\bi recommend\\b.{0,30}\\b(buy|sell)\\b", message: "Do not give investment advice." }],
  }, model);
  const r = await say("cus_010", "Did my deposit arrive?");
  assert.equal(r.step, "handover");
  assert.doesNotMatch(r.reply, /recommend/);
  assert.ok(r.trace.some((t) => t.kind === "rejected" && t.detail === "Do not give investment advice."));
});

test("limits and texts can be set", async () => {
  const { say, store, detector } = setup({
    thresholds: { flagThreshold: 2, maxAsksPerDetail: 1 },
    texts: { handedOver: "A colleague has this now. Reference: {ref}." },
  });
  for (const n of [2, 3]) {
    await say(`cus_00${n}`, "My USDT hasn't arrived.");
    const r = await say(`cus_00${n}`, hash(n));
    assert.equal(r.reply, `A colleague has this now. Reference: ${r.caseRef}.`);
  }
  await detector.run();
  assert.equal(store.listIssues().length, 1, "a ticket after 2 customers, not 5");
  assert.equal((await say("cus_009", "My deposit is missing")).step, "ask");
  assert.equal((await say("cus_009", "my deposit, sent yesterday")).step, "handover", "asked once, then a person");
});

test("a bad rules config is refused with every problem listed", () => {
  assert.throws(() => defineRules({
    causes: { "Bad Code": { label: "", type: "nope" as any } },
    rules: [
      { name: "a", phrases: ["ok phrase"], cause: "no.such.cause" },
      { name: "a", pattern: "(", cause: "other" },
      { name: "b", pattern: ".*", cause: "other" },
      { name: "c", phrases: ["hi"], cause: "other" },
      { name: "d", cause: "other" },
    ],
    disable: ["not_a_rule"],
    thresholds: { flagThreshold: 0 },
    texts: { handedOver: "No reference here." },
    replyGuards: [{ name: "g", pattern: "", message: "blocks everything" }],
  }), (err: Error) => {
    for (const part of [
      /The rules have \d+ problems/, /cause "Bad Code"/, /cause "no\.such\.cause" is not defined/, /another rule already has this name/,
      /not a valid regular expression/, /matches almost any message/, /too short to be safe/, /needs "phrases" or a "pattern"/,
      /no built-in rule called "not_a_rule"/, /thresholds\.flagThreshold/, /must include \{ref\}/, /matches an empty reply/,
    ]) assert.match(err.message, part);
    return true;
  });
});

test("the example rules file is valid and does what its names say", () => {
  const rules = loadRulesFile(new URL("../handoff.rules.example.json", import.meta.url).pathname);
  assert.deepEqual(rules.warnings, []);
  assert.deepEqual(explainMatch(rules, "I want to file a complaint"), { rule: "complaint_or_legal", cause: "complaint.formal", urgency: "high", pausesWithdrawals: false });
  assert.equal(explainMatch(rules, "I lost my card on the bus")?.pausesWithdrawals, true);
  assert.equal(explainMatch(rules, "Please move 2,500,000 for me")?.rule, "large_amount");
  assert.equal(explainMatch(rules, "I sent 2,500 yesterday"), null);
  assert.equal(explainMatch(rules, "I didn't make this withdrawal")?.rule, "account_takeover", "built-in rules still apply");
});
