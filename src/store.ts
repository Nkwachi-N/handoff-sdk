import { DatabaseSync } from "node:sqlite";
import type { ChatMessage, Evidence, HandoverCase, IssueDraft, IssueStatus, Step, Ticket } from "./types.ts";

export interface Conversation {
  id: string;
  customerId: string;
  caseRef?: string;
}

export interface StepRow {
  conversationId: string;
  customerId: string;
  step: Step;
  cause: string;
  reason: string;
  signals: Record<string, string>;
  caseRef?: string;
  at: string;
}

export interface CaseRow extends HandoverCase {
  ref: string;
  at: string;
  laterMessages: string[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, case_ref TEXT, asks TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS messages (n INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, role TEXT, text TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS evidence (n INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, tool TEXT, input TEXT, output TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS steps (n INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, customer_id TEXT, step TEXT, cause TEXT, reason TEXT, signals TEXT, case_ref TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS cases (n INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT UNIQUE, body TEXT, later TEXT NOT NULL DEFAULT '[]', at TEXT);
CREATE TABLE IF NOT EXISTS issues (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, cause TEXT, status TEXT, draft TEXT, comments TEXT NOT NULL DEFAULT '[]', case_refs TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS pauses (customer_id TEXT PRIMARY KEY, reason TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS flags (cause TEXT PRIMARY KEY, type TEXT, customers INTEGER, ticket_id TEXT, at TEXT);
`;

/** The case log. SQLite so the proof of concept runs on one laptop; pass a file path to keep data between runs. */
export class Store {
  private db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  // ---- conversations ----

  getOrCreateConversation(id: string, customerId: string): Conversation {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as any;
    if (row) {
      if (row.customer_id !== customerId) throw new Error("Conversation belongs to a different customer");
      return { id, customerId, caseRef: row.case_ref ?? undefined };
    }
    this.db.prepare("INSERT INTO conversations (id, customer_id) VALUES (?, ?)").run(id, customerId);
    return { id, customerId };
  }

  setConversationCase(id: string, ref: string): void {
    this.db.prepare("UPDATE conversations SET case_ref = ? WHERE id = ?").run(ref, id);
  }

  /** Counts how many times a detail has been asked for in this conversation, including this time. */
  incrementAsk(id: string, detail: string): number {
    const row = this.db.prepare("SELECT asks FROM conversations WHERE id = ?").get(id) as any;
    const asks = JSON.parse(row?.asks ?? "{}") as Record<string, number>;
    asks[detail] = (asks[detail] ?? 0) + 1;
    this.db.prepare("UPDATE conversations SET asks = ? WHERE id = ?").run(JSON.stringify(asks), id);
    return asks[detail];
  }

  addMessage(conversationId: string, m: ChatMessage): void {
    this.db.prepare("INSERT INTO messages (conversation_id, role, text, at) VALUES (?, ?, ?, ?)").run(conversationId, m.role, m.text, m.at);
  }

  getMessages(conversationId: string): ChatMessage[] {
    return this.db.prepare("SELECT role, text, at FROM messages WHERE conversation_id = ? ORDER BY n").all(conversationId) as unknown as ChatMessage[];
  }

  addEvidence(conversationId: string, e: Evidence): void {
    this.db.prepare("INSERT INTO evidence (conversation_id, tool, input, output, at) VALUES (?, ?, ?, ?, ?)").run(conversationId, e.tool, JSON.stringify(e.input ?? null), JSON.stringify(e.output ?? null), e.at);
  }

  getEvidence(conversationId: string): Evidence[] {
    const rows = this.db.prepare("SELECT tool, input, output, at FROM evidence WHERE conversation_id = ? ORDER BY n").all(conversationId) as any[];
    return rows.map((r) => ({ tool: r.tool, input: JSON.parse(r.input), output: JSON.parse(r.output), at: r.at }));
  }

  // ---- steps: one row per reply, the raw material for issue detection ----

  addStep(s: StepRow): void {
    this.db
      .prepare("INSERT INTO steps (conversation_id, customer_id, step, cause, reason, signals, case_ref, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(s.conversationId, s.customerId, s.step, s.cause, s.reason, JSON.stringify(s.signals), s.caseRef ?? null, s.at);
  }

  getSteps(conversationId?: string): StepRow[] {
    const rows = (conversationId
      ? this.db.prepare("SELECT * FROM steps WHERE conversation_id = ? ORDER BY n").all(conversationId)
      : this.db.prepare("SELECT * FROM steps ORDER BY n").all()) as any[];
    return rows.map(toStep);
  }

  /** Different customers per cause since a time. Counts customers, not messages. */
  causeStats(since: string): { cause: string; customers: number; firstSeen: string; lastSeen: string }[] {
    return this.db
      .prepare("SELECT cause, COUNT(DISTINCT customer_id) AS customers, MIN(at) AS firstSeen, MAX(at) AS lastSeen FROM steps WHERE at >= ? GROUP BY cause")
      .all(since) as any[];
  }

  stepsForCause(cause: string, since: string): StepRow[] {
    return (this.db.prepare("SELECT * FROM steps WHERE cause = ? AND at >= ? ORDER BY n").all(cause, since) as any[]).map(toStep);
  }

  // ---- demo inbox for handed-over cases ----

  addCase(c: HandoverCase, at: string): string {
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM cases").get() as any).n + 1;
    const ref = `CASE-${String(n).padStart(4, "0")}`;
    this.db.prepare("INSERT INTO cases (ref, body, at) VALUES (?, ?, ?)").run(ref, JSON.stringify(c), at);
    return ref;
  }

  addCaseMessage(ref: string, text: string): void {
    const row = this.db.prepare("SELECT later FROM cases WHERE ref = ?").get(ref) as any;
    if (!row) throw new Error(`Unknown case ${ref}`);
    this.db.prepare("UPDATE cases SET later = ? WHERE ref = ?").run(JSON.stringify([...JSON.parse(row.later), text]), ref);
  }

  listCases(): CaseRow[] {
    return (this.db.prepare("SELECT * FROM cases ORDER BY n").all() as any[]).map((r) => ({
      ...(JSON.parse(r.body) as HandoverCase),
      ref: r.ref,
      at: r.at,
      laterMessages: JSON.parse(r.later),
    }));
  }

  // ---- demo withdrawal pauses. There is no method to lift one: in a real system only a person can. ----

  pauseWithdrawals(customerId: string, reason: string, at: string): void {
    this.db.prepare("INSERT INTO pauses (customer_id, reason, at) VALUES (?, ?, ?) ON CONFLICT(customer_id) DO NOTHING").run(customerId, reason, at);
  }

  listPauses(): { customerId: string; reason: string; at: string }[] {
    return this.db.prepare("SELECT customer_id AS customerId, reason, at FROM pauses ORDER BY at").all() as any[];
  }

  // ---- local issue tracker ----

  createIssue(draft: IssueDraft): Ticket {
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM issues").get() as any).n + 1;
    const id = `ISS-${n}`;
    this.db.prepare("INSERT INTO issues (id, cause, status, draft) VALUES (?, ?, 'open', ?)").run(id, draft.cause, JSON.stringify(draft));
    return { id, cause: draft.cause, status: "open" };
  }

  updateIssue(id: string, draft: IssueDraft): void {
    this.db.prepare("UPDATE issues SET draft = ? WHERE id = ?").run(JSON.stringify(draft), id);
  }

  getIssue(id: string): (Ticket & { draft: IssueDraft; comments: string[]; caseRefs: string[] }) | null {
    const r = this.db.prepare("SELECT * FROM issues WHERE id = ?").get(id) as any;
    return r ? toIssue(r) : null;
  }

  findOpenIssue(cause: string): Ticket | null {
    const r = this.db.prepare("SELECT * FROM issues WHERE cause = ? AND status != 'done' ORDER BY n DESC LIMIT 1").get(cause) as any;
    return r ? { id: r.id, cause: r.cause, status: r.status } : null;
  }

  listIssues() {
    return (this.db.prepare("SELECT * FROM issues ORDER BY n").all() as any[]).map(toIssue);
  }

  setIssueStatus(id: string, status: IssueStatus): void {
    this.db.prepare("UPDATE issues SET status = ? WHERE id = ?").run(status, id);
  }

  appendToIssue(id: string, column: "comments" | "case_refs", value: string): void {
    const r = this.db.prepare(`SELECT ${column} AS v FROM issues WHERE id = ?`).get(id) as any;
    if (!r) throw new Error(`Unknown issue ${id}`);
    const list = JSON.parse(r.v) as string[];
    if (!list.includes(value)) list.push(value);
    this.db.prepare(`UPDATE issues SET ${column} = ? WHERE id = ?`).run(JSON.stringify(list), id);
  }

  // ---- detector state: what has been flagged, so nothing is raised twice ----

  getFlag(cause: string): { cause: string; type: string; customers: number; ticketId?: string } | null {
    const r = this.db.prepare("SELECT * FROM flags WHERE cause = ?").get(cause) as any;
    return r ? { cause: r.cause, type: r.type, customers: r.customers, ticketId: r.ticket_id ?? undefined } : null;
  }

  setFlag(f: { cause: string; type: string; customers: number; ticketId?: string }, at: string): void {
    this.db
      .prepare("INSERT INTO flags (cause, type, customers, ticket_id, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(cause) DO UPDATE SET type = excluded.type, customers = excluded.customers, ticket_id = excluded.ticket_id, at = excluded.at")
      .run(f.cause, f.type, f.customers, f.ticketId ?? null, at);
  }

  listFlags() {
    return this.db.prepare("SELECT cause, type, customers, ticket_id AS ticketId, at FROM flags ORDER BY at").all() as any[];
  }
}

function toStep(r: any): StepRow {
  return {
    conversationId: r.conversation_id,
    customerId: r.customer_id,
    step: r.step,
    cause: r.cause,
    reason: r.reason,
    signals: JSON.parse(r.signals ?? "{}"),
    caseRef: r.case_ref ?? undefined,
    at: r.at,
  };
}

function toIssue(r: any) {
  return {
    id: r.id as string,
    cause: r.cause as string,
    status: r.status as IssueStatus,
    draft: JSON.parse(r.draft) as IssueDraft,
    comments: JSON.parse(r.comments) as string[],
    caseRefs: JSON.parse(r.case_refs) as string[],
  };
}
