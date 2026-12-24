import type { CauseCode } from "./causes.ts";

/** The four things the agent can do next. */
export type Step = "answer" | "check" | "ask" | "handover";
export type Urgency = "normal" | "high" | "urgent";

/**
 * Who the customer is. The host app creates this from its own sign-in.
 * It never comes from chat text, so a customer cannot reach another account by typing an ID.
 */
export interface Session {
  customerId: string;
}

export interface Article {
  id: string;
  title: string;
  url: string;
  body: string;
}

export interface Deposit {
  id: string;
  txHash: string;
  network: string;
  asset: string;
  amount: string;
  status: "pending" | "credited";
  confirmations: number;
  requiredConfirmations: number;
  createdAt: string;
}

export type TxDestination =
  | "customer_address"
  | "customer_address_different_case"
  | "wrong_network"
  | "other_address";

export interface TxLookup {
  found: boolean;
  /** Where the transaction went, relative to the signed-in customer. Details are only returned for their own transactions. */
  destination?: TxDestination;
  status?: "confirming" | "confirmed";
  network?: string;
  asset?: string;
  amount?: string;
  confirmations?: number;
  requiredConfirmations?: number;
}

export interface Evidence {
  tool: string;
  input: unknown;
  output: unknown;
  at: string;
}

export interface ChatMessage {
  role: "customer" | "agent";
  text: string;
  at: string;
}

/** What the person taking over receives, so the customer does not repeat themselves. */
export interface HandoverCase {
  conversationId: string;
  customerId: string;
  cause: CauseCode;
  urgency: Urgency;
  reason: string;
  summary: string;
  checksDone: Evidence[];
  /** Actions the agent took before handing over, e.g. "withdrawals_paused". */
  actionsTaken: string[];
  transcript: ChatMessage[];
}

export type IssueType = "content" | "operations" | "product" | "bug";
export type IssueStatus = "open" | "confirmed" | "approved_for_agent" | "in_review" | "done";

/** Structured ticket fields. Built by the detector, never copied from raw chat. */
export interface IssueDraft {
  cause: CauseCode;
  type: IssueType;
  title: string;
  customerCount: number;
  firstSeen: string;
  lastSeen: string;
  expected: string;
  actual: string;
  steps: string[];
  pattern: string[];
  caseRefs: string[];
}

export interface Ticket {
  id: string;
  cause: string;
  status: IssueStatus;
  url?: string;
}

// ---- Connectors: the plug-in points. Replace any of these with your own system. ----

export interface KnowledgeConnector {
  search(query: string): Promise<Article[]>;
}

/** Read-only. There is deliberately no method that moves money or changes an account. */
export interface CustomerDataConnector {
  getDeposits(session: Session): Promise<Deposit[]>;
}

export interface BlockchainConnector {
  lookupTransaction(session: Session, hash: string): Promise<TxLookup>;
}

export interface HandoverConnector {
  createCase(c: HandoverCase): Promise<{ ref: string }>;
  addMessage(ref: string, text: string): Promise<void>;
}

export interface IssueTracker {
  /** The open ticket for this cause, if any. One open ticket per cause. */
  findOpen(cause: string): Promise<Ticket | null>;
  create(draft: IssueDraft): Promise<Ticket>;
  update(id: string, draft: IssueDraft): Promise<void>;
  /** The ticket with its description as plain text. */
  get(id: string): Promise<(Ticket & { text: string }) | null>;
  setStatus(id: string, status: IssueStatus): Promise<void>;
  comment(id: string, text: string): Promise<void>;
  linkCase(id: string, caseRef: string): Promise<void>;
}

/**
 * The one action the agent may take. It is temporary and can be undone, so it is safe to do before a person looks.
 * There is deliberately no method to lift the pause: only a person does that, after checking identity.
 */
export interface AccountSafetyConnector {
  pauseWithdrawals(session: Session, reason: string): Promise<{ paused: boolean }>;
}

export interface Connectors {
  knowledge: KnowledgeConnector;
  customerData: CustomerDataConnector;
  blockchain: BlockchainConnector;
  handover: HandoverConnector;
  /** Optional. Without it, takeover cases are handed over without a pause. */
  accountSafety?: AccountSafetyConnector;
}

export interface TraceEntry {
  kind: "rule" | "tool" | "decision" | "rejected" | "verify" | "error";
  detail: string;
}

export interface AgentResult {
  step: Step;
  reply: string;
  cause: CauseCode;
  /** Why the SDK ended on this step, for the case log. */
  reason: string;
  caseRef?: string;
  knownIssue?: string;
  /** Actions taken on the account in this turn. Empty for almost every reply. */
  actions: string[];
  trace: TraceEntry[];
}
