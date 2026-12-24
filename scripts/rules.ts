/**
 * Check a rules file, or try a message against it, before it goes live.
 *
 *   npm run rules -- check handoff.rules.json
 *   npm run rules -- try handoff.rules.json "I want to make a formal complaint"
 *   npm run rules -- try "I didn't make this withdrawal"          (built-in rules only)
 */
import { defaultSafetyRules, defineRules, explainMatch, loadRulesFile, CAUSES, type Rules } from "../src/index.ts";

const [command, ...rest] = process.argv.slice(2);
const file = rest[0]?.endsWith(".json") ? rest[0] : undefined;
const message = (file ? rest.slice(1) : rest).join(" ");

function load(): Rules {
  try {
    return file ? loadRulesFile(file) : defineRules();
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}

if (command === "check") {
  if (!file) {
    console.error("Usage: npm run rules -- check <rules.json>");
    process.exit(2);
  }
  const rules = load();
  const builtIn = new Set(defaultSafetyRules.map((r) => r.name));
  const active = new Set(rules.policy.safetyRules.map((r) => r.name));
  console.log(`${file} is valid.\n`);
  console.log(`Product: ${rules.product}`);
  console.log(`Causes: ${rules.causes.codes.length} (${rules.causes.codes.filter((c) => !Object.hasOwn(CAUSES, c)).join(", ") || "no custom ones"})`);
  console.log("\nFixed rules, in the order they are checked:");
  for (const r of rules.policy.safetyRules) {
    const pauses = r.pauseWithdrawals ?? rules.causes.get(r.cause).pauseWithdrawals ?? false;
    console.log(`  ${builtIn.has(r.name) ? "built-in" : "yours   "}  ${r.name.padEnd(22)} -> ${r.cause} (${r.urgency}${pauses ? ", pauses withdrawals" : ""})`);
  }
  for (const name of builtIn) if (!active.has(name)) console.log(`  off       ${name}`);
  console.log(`\nGuidance lines for the model: ${rules.policy.guidance.length}`);
  console.log(`Extra reply checks: ${rules.policy.replyGuards.length}`);
  console.log(`Flag a cause at ${rules.policy.flagThreshold} customers in ${rules.policy.flagWindowHours} hours. Ask for a detail at most ${rules.policy.maxAsksPerDetail} times.`);
  if (rules.warnings.length) console.log(`\nWorth a second look:\n${rules.warnings.map((w) => `  - ${w}`).join("\n")}`);
} else if (command === "try") {
  if (!message) {
    console.error('Usage: npm run rules -- try [rules.json] "a customer message"');
    process.exit(2);
  }
  const hit = explainMatch(load(), message);
  if (!hit) console.log("No fixed rule matches. The model decides the next step.");
  else console.log(`Rule "${hit.rule}" matches.\nHanded to a person with cause ${hit.cause}, urgency ${hit.urgency}.${hit.pausesWithdrawals ? "\nWithdrawals are paused first." : ""}`);
} else {
  console.error('Usage:\n  npm run rules -- check <rules.json>\n  npm run rules -- try [rules.json] "a customer message"');
  process.exit(2);
}
