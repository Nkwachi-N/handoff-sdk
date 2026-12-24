import type { IssueType, Urgency } from "./types.ts";

export interface CauseDef {
  label: string;
  /** Who fixes it if it keeps happening. "none" means it is never flagged. */
  type: IssueType | "none";
  urgency?: Urgency;
  /** Flag after a single case instead of waiting for the threshold. */
  immediate?: boolean;
  expected?: string;
  actual?: string;
  steps?: readonly string[];
  /** Plain-language meaning of evidence values, used in tickets. Key is "field=value". */
  signalNotes?: Record<string, string>;
  /** Pause the customer's withdrawals before handing over. Reversible, and only a person can lift it. */
  pauseWithdrawals?: boolean;
  /** Whether a coding agent may attempt a fix. In production, anything touching money would be false. */
  agentFixable?: boolean;
}

/**
 * The fixed list of contact reasons. A case that fits none is tagged "other"
 * and reviewed by a person, because new problems appear there first.
 */
export const CAUSES = {
  "info.general": { label: "General question answered from help content", type: "none" },
  "deposit.still_confirming": {
    label: "Deposit still confirming",
    type: "product",
    expected: "Customers can see how far along a pending deposit is.",
    actual: "Customers contact support to ask why a deposit is pending.",
  },
  "deposit.credited": { label: "Deposit already credited", type: "none" },
  "deposit.missing_details": { label: "Missing deposit, details needed", type: "none" },
  "deposit.hash_not_found": { label: "Transaction hash not found on chain", type: "none" },
  "deposit.confirmed_not_credited": {
    label: "Deposit confirmed on chain but not credited",
    type: "bug",
    urgency: "high",
    expected: "A deposit sent to a customer's deposit address is credited once it has the required confirmations.",
    actual: "The transaction is confirmed on chain, but no deposit appears on the customer's account.",
    steps: [
      "Take a customer with an Ethereum deposit address.",
      "Record a confirmed USDT transaction sent to that address.",
      "Run deposit matching and list the customer's deposits.",
    ],
    signalNotes: {
      "destination=customer_address_different_case":
        "In these cases the transaction's destination matches the customer's deposit address only when letter case is ignored.",
      "destination=customer_address":
        "In these cases the transaction's destination matches the customer's deposit address exactly.",
    },
    agentFixable: true,
  },
  "deposit.wrong_network_or_address": {
    label: "Deposit sent on the wrong network or to the wrong address",
    type: "product",
    urgency: "high",
    expected: "The deposit screen makes the supported network clear before the customer sends.",
    actual: "Customers send deposits on an unsupported network or to another address.",
  },
  "account.takeover_suspected": {
    label: "Signs that someone else is in the customer's account",
    type: "operations",
    urgency: "urgent",
    pauseWithdrawals: true,
  },
  "fraud.scam_report": {
    label: "Customer reports being scammed or contacted by an impostor",
    type: "operations",
    urgency: "urgent",
    pauseWithdrawals: true,
  },
  "account.reset_help": { label: "Customer pointed to the self-serve reset process", type: "none" },
  "account.access": { label: "Customer cannot get back into their account through the reset process", type: "operations", urgency: "high" },
  "records.mismatch": {
    label: "What the customer reports does not match the records",
    type: "bug",
    urgency: "high",
    expected: "The account shows what the customer actually sent or did.",
    actual: "After checking, the customer's account of a transaction and the records still disagree.",
    steps: ["Compare the customer's evidence with the ledger entries in the linked support cases."],
    agentFixable: false,
  },
  "payment.double_debit": {
    label: "Customer reports being debited twice",
    type: "bug",
    urgency: "urgent",
    immediate: true,
    expected: "A withdrawal debits the customer once.",
    actual: "The customer reports two debits for one withdrawal.",
    steps: ["Review the customer's withdrawal and ledger entries for the reported time."],
    agentFixable: false,
  },
  wants_person: { label: "Customer asked for a person", type: "none" },
  other: { label: "Does not fit a known cause", type: "none" },
} as const satisfies Record<string, CauseDef>;

export type BuiltInCause = keyof typeof CAUSES;
/** A built-in cause, or one a team added in its rules. */
export type CauseCode = BuiltInCause | (string & {});

export interface CauseRegistry {
  codes: string[];
  /** The definition for a code. An unknown code is treated as "other". */
  get(code: string): CauseDef;
  has(code: unknown): code is string;
}

/** The built-in causes plus a team's own. A custom entry with a built-in code replaces it. */
export function causeRegistry(custom: Record<string, CauseDef> = {}): CauseRegistry {
  const all: Record<string, CauseDef> = { ...CAUSES, ...custom };
  return {
    codes: Object.keys(all),
    get: (code) => all[code] ?? all.other,
    has: (code): code is string => typeof code === "string" && Object.hasOwn(all, code),
  };
}

export const defaultCauses = causeRegistry();
export const causeDef = (code: CauseCode): CauseDef => defaultCauses.get(code);
export const isCause = (code: unknown): code is CauseCode => defaultCauses.has(code);
export const causeCodes = defaultCauses.codes as CauseCode[];
