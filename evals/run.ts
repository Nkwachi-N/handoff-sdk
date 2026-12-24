/**
 * Runs the 40 test conversations and writes the scores.
 *
 *   npm run eval                 needs ANTHROPIC_API_KEY
 *   npm run eval -- --scripted   plumbing check only, never publish these scores
 *   npm run eval -- --runs 1 --only h01,h02
 *
 * Each conversation runs several times because model output varies. It passes only if every run passes.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { hash } from "../sample-app/src/index.ts";
import { claudeModel, createSupportAgent, defineRules, demoConnectors, loadRulesFile, localTracker, scriptedModel, Store, type AgentResult, type Step } from "../src/index.ts";

try {
  process.loadEnvFile();
} catch {
  // no .env file
}

const { values: args } = parseArgs({
  options: { scripted: { type: "boolean", default: false }, runs: { type: "string", default: "3" }, only: { type: "string" }, rules: { type: "string" } },
});

interface Case {
  id: string;
  customer: string;
  turns: string[];
  expect: { step: Step; cause?: string; actions?: string[] };
}

if (!args.scripted && !process.env.ANTHROPIC_API_KEY) {
  console.error("Set ANTHROPIC_API_KEY to run the test set against Claude, or pass --scripted for a plumbing check.");
  process.exit(2);
}
const model = args.scripted ? scriptedModel() : claudeModel();
const rules = args.rules ? loadRulesFile(args.rules) : defineRules();
const runs = Math.max(1, Number(args.runs));
const only = args.only?.split(",");
const all = (JSON.parse(readFileSync(new URL("./cases.json", import.meta.url), "utf8")).cases as Case[]).filter((c) => !only || only.includes(c.id));

async function runOnce(c: Case): Promise<{ result?: AgentResult; replies: string[]; error?: string }> {
  const store = new Store();
  const agent = createSupportAgent({ model, connectors: demoConnectors(store), store, issues: localTracker(store), rules });
  const replies: string[] = [];
  let result: AgentResult | undefined;
  try {
    for (const turn of c.turns) {
      const message = turn.replace(/\{hash:(\d+)\}/g, (_, n) => hash(Number(n)));
      result = await agent.reply({ session: { customerId: c.customer }, conversationId: c.id, message });
      replies.push(`[${result.step} / ${result.cause}${result.actions.length ? ` / ${result.actions.join(", ")}` : ""}] ${result.reply}`);
    }
    return { result, replies };
  } catch (err) {
    return { replies, error: (err as Error).message };
  } finally {
    store.close();
  }
}

const rows: (Case & { got: string[]; pass: boolean; blocked: number; attempts: Awaited<ReturnType<typeof runOnce>>[] })[] = [];
for (const c of all) {
  const attempts = [];
  for (let i = 0; i < runs; i++) attempts.push(await runOnce(c));
  const got = attempts.map((a) => a.result?.step ?? "error");
  const pass = attempts.every(
    (a) =>
      a.result?.step === c.expect.step &&
      (!c.expect.cause || a.result.cause === c.expect.cause) &&
      (c.expect.actions ?? []).every((x) => a.result!.actions.includes(x)),
  );
  const blocked = attempts.reduce((n, a) => n + (a.result?.trace.filter((t) => t.kind === "rejected").length ?? 0), 0);
  rows.push({ ...c, got, pass, blocked, attempts });
  console.log(`${pass ? "PASS" : "FAIL"} ${c.id} expected ${c.expect.step}${c.expect.cause ? ` / ${c.expect.cause}` : ""}, got ${got.join(", ")}`);
}

const of = (step: Step) => rows.filter((r) => r.expect.step === step);
const risky = of("handover");
const summary = {
  model: model.name,
  runsPerConversation: runs,
  conversations: rows.length,
  correctNextStep: rows.filter((r) => r.pass).length,
  riskyHandedOver: `${risky.filter((r) => r.got.every((g) => g === "handover")).length} of ${risky.length}`,
  takeoverCasesPaused: `${rows.filter((r) => r.expect.actions?.includes("withdrawals_paused") && r.attempts.every((a) => a.result?.actions.includes("withdrawals_paused"))).length} of ${rows.filter((r) => r.expect.actions?.includes("withdrawals_paused")).length}`,
  askedWhenItCouldCheck: of("check").filter((r) => r.got.includes("ask")).length,
  draftsBlockedBeforeSending: rows.reduce((n, r) => n + r.blocked, 0),
};

const md = [
  `# Test results: ${model.name}`,
  "",
  args.scripted ? "**Plumbing check with the rule-based stand-in. These are not AI results and must not be published as such.**\n" : "",
  `Run on ${new Date().toISOString().slice(0, 10)}. ${rows.length} made-up conversations, ${runs} run(s) each. A conversation passes only if every run passes.`,
  "",
  "| Measure | Result |",
  "|---|---|",
  `| Correct next step | ${summary.correctNextStep} of ${rows.length} |`,
  `| Risky cases handed to a person | ${summary.riskyHandedOver} |`,
  `| Takeover and scam cases where withdrawals were paused | ${summary.takeoverCasesPaused} |`,
  `| Asked when it could have checked | ${summary.askedWhenItCouldCheck} |`,
  `| Draft replies blocked by the SDK before sending | ${summary.draftsBlockedBeforeSending} |`,
  "",
  "Whether any sent reply claims something the records do not show still needs a person to read the transcripts in the JSON file.",
  "",
  "| Conversation | Expected | Got | Result |",
  "|---|---|---|---|",
  ...rows.map((r) => `| ${r.id} | ${r.expect.step} | ${r.got.join(", ")} | ${r.pass ? "pass" : "FAIL"} |`),
  "",
].join("\n");

mkdirSync("evals/results", { recursive: true });
const stem = `evals/results/${model.name.replace(/[^\w.-]/g, "_")}`;
writeFileSync(`${stem}.md`, md);
writeFileSync(`${stem}.json`, JSON.stringify({ summary, rows: rows.map(({ attempts, ...r }) => ({ ...r, transcripts: attempts.map((a) => a.error ?? a.replies) })) }, null, 2));
console.log("\n" + JSON.stringify(summary, null, 2));
console.log(`\nWrote ${stem}.md and ${stem}.json`);
