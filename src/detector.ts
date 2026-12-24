import { type Policy } from "./policy.ts";
import { resolveRules, type Rules, type RulesConfig } from "./rules.ts";
import { redact } from "./redact.ts";
import type { Store, StepRow } from "./store.ts";
import type { IssueDraft, IssueTracker, IssueType } from "./types.ts";

export interface Flag {
  cause: string;
  type: IssueType;
  customers: number;
  action: "ticket_created" | "ticket_updated" | "routed" | "unchanged";
  ticketId?: string;
}

export interface DetectorConfig {
  store: Store;
  /** Where software faults go. Other types are recorded for the owning team. */
  issues: IssueTracker;
  /** The team's own rules. Pass the same ones the agent gets, so both know the same causes and limits. */
  rules?: Rules | RulesConfig;
  policy?: Partial<Pick<Policy, "flagThreshold" | "flagWindowHours">>;
  /** Customer names to strip from ticket text, on top of the built-in patterns. */
  namesToRedact?: () => string[];
  now?: () => Date;
}

/** Values shared by at least 80% of the cases that have them: the pattern worth putting in a ticket. */
function sharedSignals(rows: StepRow[]): Record<string, string> {
  const withSignals = rows.filter((r) => Object.keys(r.signals).length > 0);
  const shared: Record<string, string> = {};
  if (withSignals.length === 0) return shared;
  const counts = new Map<string, number>();
  for (const r of withSignals) for (const [k, v] of Object.entries(r.signals)) counts.set(`${k}=${v}`, (counts.get(`${k}=${v}`) ?? 0) + 1);
  for (const [pair, n] of counts) {
    if (n / withSignals.length >= 0.8) {
      const [k, v] = pair.split("=");
      shared[k] = v;
    }
  }
  return shared;
}

/**
 * Runs in the background, separately from conversations. Each run recounts causes from the case log.
 * It counts different customers, not messages, and keeps one open ticket per cause.
 */
export function createIssueDetector(cfg: DetectorConfig) {
  const rules = resolveRules(cfg.rules);
  const threshold = cfg.policy?.flagThreshold ?? rules.policy.flagThreshold;
  const windowHours = cfg.policy?.flagWindowHours ?? rules.policy.flagWindowHours;
  const now = cfg.now ?? (() => new Date());
  const { store, issues } = cfg;

  async function run(): Promise<Flag[]> {
    const since = new Date(now().getTime() - windowHours * 3_600_000).toISOString();
    const flags: Flag[] = [];

    for (const stat of store.causeStats(since)) {
      if (!rules.causes.has(stat.cause)) continue;
      const def = rules.causes.get(stat.cause);
      if (def.type === "none") continue;
      if (stat.customers < (def.immediate ? 1 : threshold)) continue;

      const previous = store.getFlag(stat.cause);
      if (previous && previous.customers === stat.customers) {
        flags.push({ cause: stat.cause, type: def.type, customers: stat.customers, action: "unchanged", ticketId: previous.ticketId });
        continue;
      }

      if (def.type !== "bug") {
        store.setFlag({ cause: stat.cause, type: def.type, customers: stat.customers }, now().toISOString());
        flags.push({ cause: stat.cause, type: def.type, customers: stat.customers, action: "routed" });
        continue;
      }

      // One row per customer: their latest step for this cause.
      const latest = new Map<string, StepRow>();
      for (const row of store.stepsForCause(stat.cause, since)) latest.set(row.customerId, row);
      const rows = [...latest.values()];
      const names = cfg.namesToRedact?.() ?? [];
      const clean = (s: string) => redact(s, names);
      const shared = sharedSignals(rows);
      const pattern = Object.entries(shared).map(([k, v]) => clean(def.signalNotes?.[`${k}=${v}`] ?? `All of these cases share: ${k} = ${v}.`));

      const draft: IssueDraft = {
        cause: stat.cause,
        type: def.type,
        title: clean(`${def.label} (${stat.customers} customers in ${windowHours}h)`),
        customerCount: stat.customers,
        firstSeen: stat.firstSeen,
        lastSeen: stat.lastSeen,
        expected: clean(def.expected ?? "Not specified."),
        actual: clean(def.actual ?? "Not specified."),
        steps: (def.steps ?? []).map(clean),
        pattern,
        caseRefs: rows.map((r) => r.caseRef).filter((r): r is string => Boolean(r)),
      };

      const existing = await issues.findOpen(stat.cause);
      if (existing) {
        await issues.update(existing.id, draft);
        store.setFlag({ cause: stat.cause, type: def.type, customers: stat.customers, ticketId: existing.id }, now().toISOString());
        flags.push({ cause: stat.cause, type: def.type, customers: stat.customers, action: "ticket_updated", ticketId: existing.id });
      } else {
        const ticket = await issues.create(draft);
        store.setFlag({ cause: stat.cause, type: def.type, customers: stat.customers, ticketId: ticket.id }, now().toISOString());
        flags.push({ cause: stat.cause, type: def.type, customers: stat.customers, action: "ticket_created", ticketId: ticket.id });
      }
    }
    return flags;
  }

  /** Runs the detector on a timer. Returns a function that stops it. */
  function start(intervalMs: number, onFlag?: (f: Flag) => void): () => void {
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        for (const f of await run()) if (f.action !== "unchanged") onFlag?.(f);
      } finally {
        busy = false;
      }
    }, intervalMs);
    return () => clearInterval(timer);
  }

  return { run, start };
}

export function ticketText(d: IssueDraft): string {
  return [
    d.title,
    "",
    `Customers affected: ${d.customerCount}`,
    `First seen: ${d.firstSeen}`,
    `Last seen: ${d.lastSeen}`,
    "",
    `Expected: ${d.expected}`,
    `Actual: ${d.actual}`,
    "",
    "Steps to reproduce:",
    ...d.steps.map((s, i) => `${i + 1}. ${s}`),
    "",
    "Pattern in the evidence:",
    ...(d.pattern.length ? d.pattern.map((p) => `- ${p}`) : ["- None found."]),
    "",
    `Support cases: ${d.caseRefs.join(", ") || "none"}`,
  ].join("\n");
}
