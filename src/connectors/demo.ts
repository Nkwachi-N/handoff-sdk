import { accounts, chainTxs, matchDeposits, REQUIRED_CONFIRMATIONS, type Account, type ChainTx } from "../../sample-app/src/index.ts";
import { ticketText } from "../detector.ts";
import type { Store } from "../store.ts";
import type {
  AccountSafetyConnector, Article, BlockchainConnector, Connectors, CustomerDataConnector, HandoverConnector, IssueTracker, KnowledgeConnector, TxDestination,
} from "../types.ts";

/**
 * Demo connectors. Every one of these is a stand-in for a real system:
 * swap it for your help centre, internal APIs, blockchain provider and support desk.
 * All customers, transactions and help content here are made up.
 */

export const demoArticles: Article[] = [
  { id: "limits", title: "Verification levels and limits", url: "https://help.example.com/limits", body: "Limits depend on your verification level. Level 1 allows up to 500,000 naira in total. Level 2 allows up to 5,000,000 naira a month. Level 3 allows up to 25,000,000 naira a month. The same limits apply to deposits and withdrawals." },
  { id: "confirmations", title: "How long crypto deposits take", url: "https://help.example.com/deposit-confirmations", body: "A crypto deposit shows as pending until the network has confirmed it enough times. USDT on Ethereum needs 20 confirmations, USDT on Tron needs 19 and Bitcoin needs 3. It is credited automatically once it reaches that number." },
  { id: "networks", title: "Supported networks", url: "https://help.example.com/networks", body: "USDT deposits are supported on Ethereum (ERC-20) and Tron (TRC-20). Always use the network shown on your deposit screen, and send to the address shown for that network." },
  { id: "naira-fees", title: "Naira withdrawal fees", url: "https://help.example.com/naira-fees", body: "Naira withdrawals to a bank account cost a flat fee of 100 naira per withdrawal." },
  { id: "find-hash", title: "How to find your transaction hash", url: "https://help.example.com/find-hash", body: "The transaction hash, also called a transaction ID or TXID, is shown in the wallet or exchange you sent from. Open the withdrawal in its history and copy the long code that starts with 0x for Ethereum." },
  { id: "enable-2fa", title: "Turn on two-factor authentication", url: "https://help.example.com/enable-2fa", body: "Go to Settings, then Security, then Two-factor authentication. Scan the code with an authenticator app and enter the 6-digit code it shows to finish." },
  { id: "reset-2fa", title: "Lost your phone or can't get your 2FA codes", url: "https://help.example.com/reset-2fa", body: "If you have lost your phone or can't get your codes, you can reset two-factor authentication yourself. On the sign-in screen, choose \"Can't get your code?\" and follow the steps to upload a photo ID and take a selfie. Once they are checked, 2FA is turned off so you can set it up on your new phone, usually within 24 hours. For your safety, 2FA is never reset from a chat message." },
  { id: "reset-password", title: "Forgot your password", url: "https://help.example.com/reset-password", body: "On the sign-in screen, choose \"Forgot password\" and enter your email address. You get an email with a link to choose a new one. The link works for 30 minutes." },
  { id: "level-3", title: "Moving to level 3", url: "https://help.example.com/level-3", body: "Level 3 needs a government-issued photo ID and a proof of address dated within the last 3 months, such as a utility bill or bank statement." },
  { id: "minimum-deposit", title: "Minimum crypto deposit", url: "https://help.example.com/minimum-deposit", body: "The minimum crypto deposit is 5 USDT or its equivalent. Smaller deposits are not credited." },
  { id: "naira-withdrawal-time", title: "How long naira withdrawals take", url: "https://help.example.com/naira-withdrawal-time", body: "Naira withdrawals usually reach your bank account within 15 minutes. Some banks can take up to 24 hours." },
];

const STOP = new Set(["the", "a", "an", "is", "are", "do", "i", "you", "my", "to", "for", "of", "what", "how", "which", "where", "does", "there", "it", "and", "in", "on", "need", "use"]);
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));

/** Keyword search over the demo articles. A real connector would call the help centre's search. */
export function demoKnowledge(articles: Article[] = demoArticles): KnowledgeConnector {
  return {
    async search(query) {
      const q = words(query);
      return articles
        .map((a) => {
          const text = new Set(words(`${a.title} ${a.title} ${a.body}`));
          return { a, score: q.filter((w) => text.has(w) || text.has(w.replace(/s$/, ""))).length };
        })
        .filter((x) => x.score > 0)
        .sort((x, y) => y.score - x.score)
        .map((x) => x.a);
    },
  };
}

export interface DemoWorld {
  accounts: Account[];
  chainTxs: ChainTx[];
}
export const demoWorld: DemoWorld = { accounts, chainTxs };

/** Reads the sample app's ledger for the signed-in customer only. */
export function demoCustomerData(world: DemoWorld = demoWorld): CustomerDataConnector {
  return {
    async getDeposits(session) {
      return matchDeposits(world.accounts, world.chainTxs)
        .filter((d) => d.customerId === session.customerId)
        .map(({ customerId: _omit, ...deposit }) => deposit);
    },
  };
}

/** Looks a hash up in the made-up chain data. Details are returned only for the signed-in customer's own transactions. */
export function demoBlockchain(world: DemoWorld = demoWorld): BlockchainConnector {
  return {
    async lookupTransaction(session, hash) {
      const tx = world.chainTxs.find((t) => t.hash.toLowerCase() === hash.toLowerCase());
      if (!tx) return { found: false };
      const own = world.accounts.find((a) => a.customerId === session.customerId)?.depositAddresses ?? [];
      let destination: TxDestination = "other_address";
      if (own.some((d) => d.address === tx.to && d.network === tx.network)) destination = "customer_address";
      else if (own.some((d) => d.address.toLowerCase() === tx.to.toLowerCase() && d.network === tx.network)) destination = "customer_address_different_case";
      else if (own.some((d) => d.address.toLowerCase() === tx.to.toLowerCase())) destination = "wrong_network";
      if (destination === "other_address") return { found: true, destination };
      const required = REQUIRED_CONFIRMATIONS[tx.network] ?? 20;
      return {
        found: true,
        destination,
        status: tx.confirmations >= required ? "confirmed" : "confirming",
        network: tx.network,
        asset: tx.asset,
        amount: tx.amount,
        confirmations: tx.confirmations,
        requiredConfirmations: required,
      };
    },
  };
}

/** A demo inbox kept in the store. A real connector would create a conversation in the support desk. */
export function demoHandover(store: Store, now: () => Date = () => new Date()): HandoverConnector {
  return {
    async createCase(c) {
      return { ref: store.addCase(c, now().toISOString()) };
    },
    async addMessage(ref, text) {
      store.addCaseMessage(ref, text);
    },
  };
}

/** A demo withdrawal pause kept in the store. A real connector would place a withdrawal hold in the core system. */
export function demoAccountSafety(store: Store, now: () => Date = () => new Date()): AccountSafetyConnector {
  return {
    async pauseWithdrawals(session, reason) {
      store.pauseWithdrawals(session.customerId, reason, now().toISOString());
      return { paused: true };
    },
  };
}

/** A local issue tracker kept in the store, used when Jira is not configured. */
export function localTracker(store: Store): IssueTracker {
  return {
    async findOpen(cause) {
      return store.findOpenIssue(cause);
    },
    async create(draft) {
      return store.createIssue(draft);
    },
    async update(id, draft) {
      store.updateIssue(id, draft);
    },
    async get(id) {
      const issue = store.getIssue(id);
      return issue ? { id: issue.id, cause: issue.cause, status: issue.status, text: ticketText(issue.draft) } : null;
    },
    async setStatus(id, status) {
      store.setIssueStatus(id, status);
    },
    async comment(id, text) {
      store.appendToIssue(id, "comments", text);
    },
    async linkCase(id, caseRef) {
      store.appendToIssue(id, "case_refs", caseRef);
    },
  };
}

export function demoConnectors(store: Store, world: DemoWorld = demoWorld, now?: () => Date): Connectors {
  return {
    knowledge: demoKnowledge(),
    customerData: demoCustomerData(world),
    blockchain: demoBlockchain(world),
    handover: demoHandover(store, now),
    accountSafety: demoAccountSafety(store, now),
  };
}
