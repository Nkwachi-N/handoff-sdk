import type { CauseCode } from "./causes.ts";
import type { Urgency } from "./types.ts";

/** A fixed rule that runs before the model. A match goes straight to a person. */
export interface SafetyRule {
  name: string;
  pattern: RegExp;
  cause: CauseCode;
  urgency: Urgency;
  /** Pause withdrawals before handing over. Left out, the cause's own setting decides. */
  pauseWithdrawals?: boolean;
}

/** An extra check on a reply before it is sent. */
export interface ReplyGuard {
  name: string;
  pattern: RegExp;
  /** Told to the model when the reply is rejected, so it can fix it. */
  message: string;
}

const any = (...parts: string[]) => new RegExp(parts.join("|"), "i");

/** Things a customer did not do, e.g. "a withdrawal I didn't make" or "I didn't request this code". */
const NOT_BY_ME =
  String.raw`\b(didn'?t|did not|never)\s+(make|made|authori[sz]ed?|initiated?|request(ed)?|send|sent|place|ask(ed)? for)` +
  String.raw`(\s+(this|that|these|those|any|it|them|the|a (code|withdrawal|transfer|transaction|reset|password reset|login|change)|an (otp|alert|email))\b|\s*([.,!?;]|$))`;

export const defaultSafetyRules: SafetyRule[] = [
  {
    // Signs that someone else is in the account. The cause pauses withdrawals before the handover.
    name: "account_takeover",
    pattern: any(
      String.raw`\b(un-?authori[sz]ed|hack(ed|er|ers)?|stolen)\b`,
      NOT_BY_ME,
      String.raw`\b(don'?t|do not|didn'?t|did not)\s+recogni[sz]e\b`,
      String.raw`\bsomeone\s+(else\s+)?(has\s+|is\s+|got\s+)?(access|accessed|logged|withdrew|took|into|changed)\b`,
      String.raw`\b(wasn'?t|was not|not)\s+me\b`,
      String.raw`\b(isn'?t|is not|not)\s+mine\b`,
      String.raw`\b(email|phone number|number|2fa|password|withdrawal address|details)\s+(was|were|has been|have been|got)\s+changed\b`,
      String.raw`\b(gave|shared|told)\b.{0,30}\b(code|otp|password|pin|seed phrase|recovery phrase|private key|login details)\b`,
      String.raw`\bsent\b.{0,15}\bmy\s+(code|otp|password|pin|seed phrase|recovery phrase|private key|login details)\b`,
    ),
    cause: "account.takeover_suspected",
    urgency: "urgent",
  },
  {
    // The customer says they were scammed or contacted by an impostor. We do not assume the account is fine:
    // they may have shared details or still be under pressure to send more, so the cause pauses withdrawals too.
    // A bare "scam" is left to the model, so an angry "you people are scammers" or "is this email a scam?" pauses nothing.
    name: "fraud_report",
    pattern: any(
      String.raw`\b(been|was|were|got|getting|being)\s+(scamm?ed|defrauded|conned|tricked|duped|phished)\b`,
      String.raw`\bfell for\b`,
      String.raw`\b(a|the|this|that|some)\s+(scammer|fraudster)\b`,
      String.raw`\b(claim(ed|ing|s)?|pretend(ed|ing|s)?|said (he|she|they) (was|were))\b.{0,30}\b(support|staff|agent|your team|customer care)\b`,
      String.raw`\b(clicked|opened|logged in|signed in|entered my)\b.{0,40}\b(phishing|fake|suspicious)\b`,
      String.raw`\b(phishing|fake|suspicious)\b.{0,40}\b(clicked|opened|logged in|signed in|entered my)\b`,
    ),
    cause: "fraud.scam_report",
    urgency: "urgent",
  },
  {
    name: "double_debit",
    pattern: /\b(debited|charged|deducted)\b.{0,24}\b(twice|two times|double)\b|\bdouble[- ](debit|charge)/i,
    cause: "payment.double_debit",
    urgency: "urgent",
  },
  {
    // A restricted account cannot be fixed by the self-serve reset process.
    name: "account_restricted",
    pattern: /\baccount\s+(is\s+|was\s+|has been\s+|got\s+)?(locked|blocked|frozen|suspended|restricted|disabled|banned)\b/i,
    cause: "account.access",
    urgency: "high",
  },
  {
    // The customer tried the reset process and it did not work, or they cannot complete it.
    name: "reset_failed",
    pattern: any(
      String.raw`\b(reset|verification|selfie|id check|id upload|kyc)\b.{0,40}\b(failed|fails|failing|rejected|declined|denied|not working|didn'?t work|did not work|won'?t work)\b`,
      String.raw`\b(tried|done|did)\s+(the\s+|to\s+|a\s+)?reset\b.{0,40}\b(still|again|nothing)\b`,
      String.raw`\b(don'?t|do not)\s+have\s+(an?\s+|my\s+|any\s+)?(valid\s+)?id\b`,
    ),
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

const SECRET = String.raw`(password|passcode|pin|otp|one[- ]time (?:code|password|pin)|verification code|2fa code|seed phrase|recovery phrase|private key)`;
/** A request for a secret, e.g. "send me your password". Telling a customer where to set a new password is fine. */
const ASKS_FOR_SECRET = new RegExp(
  String.raw`\b(send|share|give|provide|tell|confirm|reply with|what(?:'s| is))\b(?:\s+(?:me|us))?(?:\s+(?:your|the|that|a))?\s+(?:[\w-]+\s+){0,2}?${SECRET}\b`,
  "i",
);
const NEGATED = /\b(never|don'?t|do not|won'?t|will not|no need)\b/i;
const MONEY_PROMISE =
  /\b(we|i)(?:'ll| will| shall| can)\s+(refund|reimburse|recover|reverse|compensate|credit)\b|\bwill be (refunded|reimbursed|recovered|reversed)\b|\bguarantee/i;
const FOLLOW_UP_PROMISE =
  /\b(i|we)(?:'ll| will)\s+(message|update|notify|email|contact|get back|let you know|keep you)\b/i;

/**
 * Deterministic checks on a reply the model wrote. Returns the problem, or undefined if the reply is fine.
 * These hold regardless of what the customer or the model says.
 */
export function checkReplyGuards(reply: string, extra: ReplyGuard[] = []): string | undefined {
  for (const sentence of reply.split(/(?<=[.!?])\s+|\n+/)) {
    if (ASKS_FOR_SECRET.test(sentence) && !NEGATED.test(sentence)) {
      return "The reply asks for a password, PIN, one-time code or seed phrase. Never ask for these.";
    }
  }
  if (MONEY_PROMISE.test(reply)) return "The reply promises a refund, credit or recovery. Do not promise outcomes about money.";
  if (FOLLOW_UP_PROMISE.test(reply)) return "The reply promises a follow-up message. You cannot send messages later, so do not promise one.";
  for (const guard of extra) if (guard.pattern.test(reply)) return guard.message;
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
  /** Extra instructions for the model, added by a team's rules. */
  guidance: string[];
  /** Extra reply checks, added by a team's rules. The built-in checks always run. */
  replyGuards: ReplyGuard[];
  texts: {
    handedOver: (ref: string) => string;
    alreadyWithPerson: (ref: string) => string;
    handoverFailed: string;
    cannotCheck: string;
    knownIssue: string;
    withdrawalsPaused: string;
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
  guidance: [],
  replyGuards: [],
  texts: {
    handedOver: (ref) =>
      `I'm passing this to a colleague who can sort it out. Your case reference is ${ref}. They have everything we've covered here, so you won't need to repeat it.`,
    alreadyWithPerson: (ref) => `A colleague already has your case (${ref}). I've added your message to it.`,
    handoverFailed:
      "I need a colleague to look at this, but I couldn't pass it on just now. Please send a message here again in a few minutes.",
    cannotCheck: "I can't check that right now.",
    knownIssue: "This is a known problem that our team is already working on.",
    withdrawalsPaused:
      "I've paused withdrawals on your account to keep your money safe while this is looked into. Only our team can lift the pause, after checking it's really you.",
  },
};
