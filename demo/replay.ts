/**
 * Replays the demo story: six customers with missing deposits, a few seconds of compressed time.
 *
 *   npm run demo              uses Claude if ANTHROPIC_API_KEY is set, otherwise the scripted stand-in
 *   npm run demo -- --scripted
 *
 * Conversations, issue detection and the fix run on separate tracks:
 * the detector is a background job that recounts causes while customers keep arriving.
 */
import { mkdirSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { accounts, customerId, hash } from "../sample-app/src/index.ts";
import {
  claudeModel, createIssueDetector, createSupportAgent, defineRules, demoConnectors, jiraFromEnv, loadRulesFile, localTracker, scriptedModel, Store,
} from "../src/index.ts";

try {
  process.loadEnvFile();
} catch {
  // no .env file
}

const useClaude = Boolean(process.env.ANTHROPIC_API_KEY) && !process.argv.includes("--scripted");
const model = useClaude ? claudeModel() : scriptedModel();

mkdirSync(".handoff", { recursive: true });
rmSync(".handoff/demo.db", { force: true });
const store = new Store(".handoff/demo.db");
const jira = jiraFromEnv();
const tracker = jira ?? localTracker(store);
const rulesArg = process.argv.indexOf("--rules");
const rules = rulesArg > -1 ? loadRulesFile(process.argv[rulesArg + 1]) : defineRules();
const agent = createSupportAgent({ model, connectors: demoConnectors(store), store, issues: tracker, rules });
const detector = createIssueDetector({ store, issues: tracker, rules, namesToRedact: () => accounts.map((a) => a.name) });

const line = (s = "") => console.log(s);
const name = (n: number) => accounts[n - 1].name.split(" ")[0];

line(`Handoff demo. Model: ${model.name}${useClaude ? "" : " (rule-based stand-in, not an AI model)"}. Tracker: ${jira ? "Jira" : "local"}.`);
line("All customers and transactions are made up.\n");

const stopDetector = detector.start(100, (f) => {
  line(`   [background] issue detector: ${f.cause} reported by ${f.customers} customers -> ${f.action.replace("_", " ")}${f.ticketId ? ` ${f.ticketId}` : ""}`);
});

async function say(n: number, text: string) {
  const r = await agent.reply({ session: { customerId: customerId(n) }, conversationId: `conv_${n}`, message: text });
  line(`${name(n)}: ${text}`);
  line(`   agent [${r.step}]: ${r.reply.replace(/\n+/g, " ")}`);
  return r;
}

/** One customer's missing-deposit conversation. The hash is only sent if the agent asks for it. */
async function missingDeposit(n: number) {
  const first = await say(n, "My USDT hasn't arrived.");
  if (first.step === "ask") await say(n, hash(n));
}

line("--- Track 1: conversations (each is independent) ---");
await say(10, "What are the deposit and withdrawal limits for level 2?");
await say(1, "Why is my deposit still pending?");
await say(8, "I lost my phone and can't get my 2FA codes.");
await say(9, "I got a login alert from a phone that isn't mine, and now there's a withdrawal I didn't make.");
await Promise.all([missingDeposit(2), missingDeposit(3)]);
await missingDeposit(4);
await Promise.all([missingDeposit(5), missingDeposit(6)]);

const cause = "deposit.confirmed_not_credited";
let ticket = null;
for (let i = 0; i < 30 && !ticket; i++) {
  await sleep(100);
  ticket = await tracker.findOpen(cause);
}

if (!ticket) {
  line("\nNo ticket was created. If the bug in sample-app is already fixed, deposits are credited and there is nothing to flag.");
} else {
  line(`\n--- Track 2: the detector created ticket ${ticket.id} ---`);
  line((await tracker.get(ticket.id))!.text.split("\n").map((l) => `   ${l}`).join("\n"));

  if (jira) {
    line(`\nMove ${ticket.id} to "Confirmed" on your Jira board, then to "Approved for agent" when you want the coding agent to try a fix.`);
  } else {
    line(`\n[person] confirms ${ticket.id} on the board.`);
    await tracker.setStatus(ticket.id, "confirmed");
    line("\n--- A sixth customer arrives after the ticket is confirmed ---");
    await missingDeposit(7);
    await sleep(300);
    line(`\n[person] approves ${ticket.id} for the coding agent.`);
    await tracker.setStatus(ticket.id, "approved_for_agent");
  }
}

await sleep(200);
stopDetector();

const steps = store.getSteps();
const count = (s: string) => steps.filter((x) => x.step === s).length;
line("\n--- Summary ---");
line(`Replies: ${steps.length} (answer ${count("answer")}, check ${count("check")}, ask ${count("ask")}, handover ${count("handover")})`);
line(`Cases waiting for a person: ${store.listCases().length}`);
line(`Accounts with withdrawals paused: ${store.listPauses().length}`);
if (ticket) {
  line(`Ticket: ${ticket.id}${ticket.url ? ` ${ticket.url}` : ""}`);
  line(`\nTrack 3, the fix: npm run fix -- --ticket ${ticket.id}`);
}
store.close();
