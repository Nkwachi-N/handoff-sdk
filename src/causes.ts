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
  "account.unauthorised_transaction": {
    label: "Customer reports activity they did not authorise",
    type: "operations",
    urgency: "urgent",
  },
  "account.access": { label: "Customer cannot access their account", type: "operations", urgency: "high" },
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

export type CauseCode = keyof typeof CAUSES;

export const causeDef = (code: CauseCode): CauseDef => CAUSES[code];
export const isCause = (code: unknown): code is CauseCode =>
  typeof code === "string" && Object.hasOwn(CAUSES, code);
export const causeCodes = Object.keys(CAUSES) as CauseCode[];
