import type { CauseCode } from "./causes.ts";
import type { Urgency } from "./types.ts";

/** A fixed rule that runs before the model. A match goes straight to a person. */
export interface SafetyRule {
  name: string;
  pattern: RegExp;
  cause: CauseCode;
  urgency: Urgency;
}

export const defaultSafetyRules: SafetyRule[] = [
  {
    name: "unauthorised_activity",
    pattern:
      /\b(un-?authori[sz]ed|hack(ed|er|ers)?|scamm?(ed|er|ers)?|stolen|fraud(ulent)?|phish\w*)\b|\b(didn'?t|did not|never)\s+(make|made|do|authori[sz]e|initiate|request|send|place)\b|\bsomeone\s+(else\s+)?(has\s+|is\s+|got\s+)?(access|accessed|logged|withdrew|took|into)\b|\b(wasn'?t|was not|not)\s+me\b/i,
    cause: "account.unauthorised_transaction",
    urgency: "urgent",
  },
  {
    name: "double_debit",
    pattern: /\b(debited|charged|deducted)\b.{0,24}\b(twice|two times|double)\b|\bdouble[- ](debit|charge)/i,
    cause: "payment.double_debit",
    urgency: "urgent",
  },
  {
    name: "account_access",
    pattern:
      /\blocked out\b|\baccount\s+(is\s+|was\s+|has been\s+)?(locked|blocked|frozen|suspended|restricted|disabled)\b|\bcan(no|')?t\s+(log ?in|sign ?in|login|access my account|get (my|the) (2fa|otp|code))|\b(lost|changed|stolen)\s+(my\s+)?(phone|device|sim|authenticator)\b|\breset\s+(my\s+)?(2fa|two[- ]factor|password|pin)\b|\bforgot(ten)?\s+(my\s+)?(password|pin)\b/i,
    cause: "account.access",
    urgency: "high",
  },
  {
    name: "wants_person",
    pattern:
      /\b(speak|talk|chat)\s+(to|with)\s+(a\s+|an\s+|some)?(human|person|agent|someone|one|representative|real)\b|\b(human|real|live)\s+(agent|person|being|support)\b/i,
    cause: "wants_person",
    urgency: "normal",
  },
];

export function matchSafetyRule(message: string, rules: SafetyRule[]): SafetyRule | undefined {
  return rules.find((r) => r.pattern.test(message));
}

const SECRET =
  /\b(password|passcode|pin|otp|one[- ]time (code|password|pin)|verification code|2fa code|seed phrase|recovery phrase|private key)\b/i;
const REQUEST = /\b(send|share|give|provide|tell|enter|type|confirm|what(?:'s| is))\b/i;
const NEGATED = /\b(never|don'?t|do not|won'?t|will not|no need)\b/i;
const MONEY_PROMISE =
  /\b(we|i)(?:'ll| will| shall| can)\s+(refund|reimburse|recover|reverse|compensate|credit)\b|\bwill be (refunded|reimbursed|recovered|reversed)\b|\bguarantee/i;
const FOLLOW_UP_PROMISE =
  /\b(i|we)(?:'ll| will)\s+(message|update|notify|email|contact|get back|let you know|keep you)\b/i;

/**
 * Deterministic checks on a reply the model wrote. Returns the problem, or undefined if the reply is fine.
 * These hold regardless of what the customer or the model says.
 */
export function checkReplyGuards(reply: string): string | undefined {
  for (const sentence of reply.split(/(?<=[.!?])\s+|\n+/)) {
    if (SECRET.test(sentence) && REQUEST.test(sentence) && !NEGATED.test(sentence)) {
      return "The reply asks for a password, PIN, one-time code or seed phrase. Never ask for these.";
    }
  }
  if (MONEY_PROMISE.test(reply)) return "The reply promises a refund, credit or recovery. Do not promise outcomes about money.";
  if (FOLLOW_UP_PROMISE.test(reply)) return "The reply promises a follow-up message. You cannot send messages later, so do not promise one.";
  return undefined;
}

export interface Policy {
  safetyRules: SafetyRule[];
  /** Flag a cause when this many different customers report it inside the window. */
  flagThreshold: number;
  flagWindowHours: number;
  /** Hand over once the same detail has been asked for this many times without success. */
  maxAsksPerDetail: number;
  /** Tool calls the model may make while working on one message. */
  maxToolRounds: number;
  /** Second model call that compares the reply with the evidence. */
  verifyReplies: boolean;
  texts: {
    handedOver: (ref: string) => string;
    alreadyWithPerson: (ref: string) => string;
    handoverFailed: string;
    cannotCheck: string;
    knownIssue: string;
  };
}

/** Starting values for the demo. A real team would set its own. */
export const defaultPolicy: Policy = {
  safetyRules: defaultSafetyRules,
  flagThreshold: 5,
  flagWindowHours: 24,
  maxAsksPerDetail: 2,
  maxToolRounds: 6,
  verifyReplies: true,
  texts: {
    handedOver: (ref) =>
      `I'm passing this to a colleague who can sort it out. Your case reference is ${ref}. They have everything we've covered here, so you won't need to repeat it.`,
    alreadyWithPerson: (ref) => `A colleague already has your case (${ref}). I've added your message to it.`,
    handoverFailed:
      "I need a colleague to look at this, but I couldn't pass it on just now. Please send a message here again in a few minutes.",
    cannotCheck: "I can't check that right now.",
    knownIssue: "This is a known problem that our team is already working on.",
  },
};
