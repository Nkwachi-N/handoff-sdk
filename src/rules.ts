import { readFileSync } from "node:fs";
import { causeRegistry, type CauseDef, type CauseRegistry } from "./causes.ts";
import { defaultPolicy, defaultSafetyRules, type Policy, type ReplyGuard, type SafetyRule } from "./policy.ts";
import type { Urgency } from "./types.ts";

/**
 * A team's own rules. Everything here is plain data, so it can live in a JSON file
 * that a support lead edits without touching the SDK's code.
 */
export interface RulesConfig {
  /** What the product is, in a few words. The model is told it supports this. Default: "a crypto exchange". */
  product?: string;
  /** Contact reasons to add, or built-in ones to change. Keyed by cause code. */
  causes?: Record<string, CauseDef>;
  /**
   * Fixed rules that send a message straight to a person. Checked in order, after the two protective built-in rules
   * (account_takeover and fraud_report) and before the other built-in rules.
   */
  rules?: RuleInput[];
  /** Names of built-in rules to turn off. */
  disable?: string[];
  /** Extra instructions for the model, in plain sentences. For judgement calls a fixed rule cannot express. */
  guidance?: string[];
  /** Extra checks on a reply before it is sent. The built-in checks cannot be removed. */
  replyGuards?: { name: string; pattern: string | RegExp; message: string }[];
  thresholds?: { flagThreshold?: number; flagWindowHours?: number; maxAsksPerDetail?: number };
  /** What the customer is told. "{ref}" stands for the case reference. */
  texts?: {
    handedOver?: string;
    alreadyWithPerson?: string;
    handoverFailed?: string;
    cannotCheck?: string;
    knownIssue?: string;
    withdrawalsPaused?: string;
  };
}

export interface RuleInput {
  name: string;
  /** Words or phrases to look for. Case is ignored and each must appear as whole words. */
  phrases?: string[];
  /** A regular expression, for anything phrases cannot express. Case is ignored. */
  pattern?: string | RegExp;
  /** The cause code to hand over with. Must be a built-in cause or one from "causes". */
  cause: string;
  urgency?: Urgency;
  /** Pause withdrawals before handing over. Leave out to follow the cause's own setting. */
  pauseWithdrawals?: boolean;
}

export interface Rules {
  product: string;
  causes: CauseRegistry;
  policy: Policy;
  /** Things worth a second look, such as a safety rule that was turned off. Not errors. */
  warnings: string[];
  /** Marks an object that defineRules has already checked. */
  compiled: true;
}

const URGENCIES = new Set(["normal", "high", "urgent"]);
const TYPES = new Set(["content", "operations", "product", "bug", "none"]);
const PROTECTIVE = new Set(["account_takeover", "fraud_report"]);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "my lawyer" matches "My  lawyer" and "my lawyer's", but not "my lawyers". Apostrophes may be straight, curly or missing. */
function phraseToPattern(phrase: string): string {
  const body = escape(phrase.trim()).replace(/\s+/g, "\\s+").replace(/['\u2019]/g, "['\u2019]?");
  return `(?<![\\w])${body}(?![\\w])`;
}

/**
 * Checks a rules config and turns it into what the agent and the detector use.
 * Throws one error that lists every problem, so a bad rules file never half-loads.
 */
export function defineRules(config: RulesConfig = {}): Rules {
  const problems: string[] = [];
  const warnings: string[] = [];

  for (const [code, def] of Object.entries(config.causes ?? {})) {
    if (!/^[a-z][a-z0-9_.]*$/.test(code)) problems.push(`cause "${code}": codes are lowercase letters, digits, dots and underscores, such as "card.declined".`);
    if (!def || typeof def.label !== "string" || !def.label.trim()) problems.push(`cause "${code}": needs a "label" a person can read.`);
    if (!def || !TYPES.has(def.type)) problems.push(`cause "${code}": "type" must be one of content, operations, product, bug or none.`);
    if (def?.urgency && !URGENCIES.has(def.urgency)) problems.push(`cause "${code}": "urgency" must be normal, high or urgent.`);
  }
  const causes = causeRegistry(problems.length ? {} : config.causes);

  const builtIn = new Set(defaultSafetyRules.map((r) => r.name));
  for (const name of config.disable ?? []) {
    if (!builtIn.has(name)) problems.push(`disable: there is no built-in rule called "${name}". The built-in rules are ${[...builtIn].join(", ")}.`);
    else if (PROTECTIVE.has(name)) warnings.push(`You turned off the built-in rule "${name}". Messages it caught will no longer pause withdrawals or go straight to a person unless one of your own rules catches them.`);
  }

  const custom: SafetyRule[] = [];
  const seen = new Set<string>();
  for (const [i, r] of (config.rules ?? []).entries()) {
    const where = `rule ${i + 1}${r?.name ? ` ("${r.name}")` : ""}`;
    if (!r?.name || typeof r.name !== "string") { problems.push(`${where}: needs a "name".`); continue; }
    if (seen.has(r.name)) problems.push(`${where}: another rule already has this name.`);
    seen.add(r.name);
    if (PROTECTIVE.has(r.name)) warnings.push(`Your rule "${r.name}" replaces the built-in rule of that name. Check that it still catches the messages that should pause withdrawals.`);
    if (!causes.has(r.cause)) problems.push(`${where}: cause "${r.cause}" is not defined. Add it under "causes" or use a built-in one.`);
    if (r.urgency && !URGENCIES.has(r.urgency)) problems.push(`${where}: "urgency" must be normal, high or urgent.`);

    const parts: string[] = [];
    for (const p of r.phrases ?? []) {
      if (typeof p !== "string" || p.trim().length < 3) problems.push(`${where}: the phrase ${JSON.stringify(p)} is too short to be safe. Use at least 3 characters.`);
      else parts.push(phraseToPattern(p));
    }
    if (r.pattern !== undefined) {
      try {
        parts.push(`(?:${r.pattern instanceof RegExp ? r.pattern.source : r.pattern})`);
        new RegExp(parts[parts.length - 1]);
      } catch (err) {
        problems.push(`${where}: "pattern" is not a valid regular expression (${(err as Error).message}).`);
        parts.pop();
      }
    }
    if (parts.length === 0) {
      if (!r.phrases?.length && r.pattern === undefined) problems.push(`${where}: needs "phrases" or a "pattern".`);
      continue;
    }
    const pattern = new RegExp(parts.join("|"), "i");
    if (pattern.test("") || pattern.test("hello")) { problems.push(`${where}: it matches almost any message, so every customer would be handed over. Make it more specific.`); continue; }
    custom.push({
      name: r.name,
      pattern,
      cause: r.cause,
      urgency: r.urgency ?? causes.get(r.cause).urgency ?? "normal",
      ...(typeof r.pauseWithdrawals === "boolean" ? { pauseWithdrawals: r.pauseWithdrawals } : {}),
    });
  }

  const replyGuards: ReplyGuard[] = [];
  for (const [i, g] of (config.replyGuards ?? []).entries()) {
    const where = `reply guard ${i + 1}${g?.name ? ` ("${g.name}")` : ""}`;
    if (!g?.name || !g.message) { problems.push(`${where}: needs a "name" and a "message" that tells the model what was wrong.`); continue; }
    try {
      const pattern = new RegExp(g.pattern instanceof RegExp ? g.pattern.source : g.pattern, "i");
      if (pattern.test("")) problems.push(`${where}: it matches an empty reply, so every reply would be blocked.`);
      else replyGuards.push({ name: g.name, pattern, message: g.message });
    } catch (err) {
      problems.push(`${where}: "pattern" is not a valid regular expression (${(err as Error).message}).`);
    }
  }

  const guidance = config.guidance ?? [];
  if (guidance.length > 20) problems.push(`guidance: ${guidance.length} lines is too many for the model to follow reliably. Keep it to 20.`);
  for (const [i, line] of guidance.entries()) {
    if (typeof line !== "string" || !line.trim()) problems.push(`guidance line ${i + 1}: must be a sentence.`);
    else if (line.length > 300) problems.push(`guidance line ${i + 1}: keep each line under 300 characters.`);
  }

  const th = config.thresholds ?? {};
  for (const key of ["flagThreshold", "flagWindowHours", "maxAsksPerDetail"] as const) {
    if (th[key] !== undefined && (!Number.isInteger(th[key]) || th[key]! < 1)) problems.push(`thresholds.${key}: must be a whole number of 1 or more.`);
  }

  const tx = config.texts ?? {};
  for (const key of ["handedOver", "alreadyWithPerson"] as const) {
    if (tx[key] !== undefined && !tx[key]!.includes("{ref}")) problems.push(`texts.${key}: must include {ref}, so the customer gets their case reference.`);
  }
  for (const [key, value] of Object.entries(tx)) {
    if (typeof value !== "string" || !value.trim()) problems.push(`texts.${key}: must be a sentence.`);
  }

  for (const [code, def] of Object.entries(config.causes ?? {})) {
    if (def && def.pauseWithdrawals === false && (code === "account.takeover_suspected" || code === "fraud.scam_report")) {
      warnings.push(`Cause "${code}" no longer pauses withdrawals. A customer who reports this will be handed over with withdrawals still open.`);
    }
  }

  if (problems.length) {
    throw new Error(`The rules have ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n- ${problems.join("\n- ")}`);
  }

  const off = new Set([...(config.disable ?? []), ...custom.map((r) => r.name)]);   // a rule of yours with a built-in name replaces it
  const fill = (template: string) => (ref: string) => template.replaceAll("{ref}", ref);
  const policy: Policy = {
    ...defaultPolicy,
    ...th,
    // The two protective built-in rules are checked first, so a team's rule cannot shadow a withdrawal pause by accident.
    // To change them, turn them off or replace them by name, which is reported as a warning.
    safetyRules: [
      ...defaultSafetyRules.filter((r) => PROTECTIVE.has(r.name) && !off.has(r.name)),
      ...custom,
      ...defaultSafetyRules.filter((r) => !PROTECTIVE.has(r.name) && !off.has(r.name)),
    ],
    guidance: guidance.map((g) => g.trim()),
    replyGuards,
    texts: {
      ...defaultPolicy.texts,
      ...(tx.handoverFailed ? { handoverFailed: tx.handoverFailed } : {}),
      ...(tx.cannotCheck ? { cannotCheck: tx.cannotCheck } : {}),
      ...(tx.knownIssue ? { knownIssue: tx.knownIssue } : {}),
      ...(tx.withdrawalsPaused ? { withdrawalsPaused: tx.withdrawalsPaused } : {}),
      ...(tx.handedOver ? { handedOver: fill(tx.handedOver) } : {}),
      ...(tx.alreadyWithPerson ? { alreadyWithPerson: fill(tx.alreadyWithPerson) } : {}),
    },
  };

  return { product: config.product?.trim() || "a crypto exchange", causes, policy, warnings, compiled: true };
}

/** Reads a rules file. JSON only, so it holds data and never code. */
export function loadRulesFile(path: string): Rules {
  let config: RulesConfig;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Could not read the rules file ${path}: ${(err as Error).message}`);
  }
  return defineRules(config);
}

/** Accepts rules that are already checked, a plain config, or nothing. */
export function resolveRules(rules?: Rules | RulesConfig): Rules {
  return rules && (rules as Rules).compiled === true ? (rules as Rules) : defineRules(rules as RulesConfig | undefined);
}

/** Which fixed rule, if any, a message would hit. For trying rules out before they go live. */
export function explainMatch(rules: Rules, message: string) {
  const rule = rules.policy.safetyRules.find((r) => r.pattern.test(message));
  if (!rule) return null;
  const pauses = rule.pauseWithdrawals ?? rules.causes.get(rule.cause).pauseWithdrawals ?? false;
  return { rule: rule.name, cause: rule.cause, urgency: rule.urgency, pausesWithdrawals: pauses };
}
