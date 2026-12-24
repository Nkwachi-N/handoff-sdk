import type { Model, ModelRequest, ToolCall } from "./types.ts";

/**
 * A rule-based stand-in for a real model, so the demo and the unit tests run offline with no API key.
 * It follows the same tool protocol as a real model but only understands the demo's journeys.
 * Never publish evaluation scores from it: it shows the plumbing works, not how well an AI agent decides.
 */
export function scriptedModel(): Model {
  let n = 0;
  const call = (name: string, input: Record<string, unknown> = {}): ToolCall[] => [{ id: `s${++n}`, name, input }];

  return {
    name: "scripted",
    async complete(req: ModelRequest): Promise<ToolCall[]> {
      if (req.tools.some((t) => t.name === "verdict")) return call("verdict", { supported: true });

      const first = req.messages[0];
      const prompt = first.role === "user" ? first.text : "";
      const latest = /LATEST CUSTOMER MESSAGE:\n<<<([\s\S]*)>>>/.exec(prompt)?.[1]?.trim() ?? "";
      const prior = JSON.parse(/CHECKS ALREADY DONE \(JSON\): (.*)/.exec(prompt)?.[1] ?? "[]") as {
        tool: string;
        output: any;
      }[];
      const seen = new Map<string, any>(prior.map((e) => [e.tool, e.output]));
      for (const m of req.messages) {
        if (m.role === "tool") for (const r of m.results) seen.set(r.name, r.output);
      }
      const thisTurn = new Set(
        req.messages.flatMap((m) => (m.role === "tool" ? m.results.map((r) => r.name) : [])),
      );

      const decide = (d: Record<string, unknown>) => call("decide", d);
      const text = latest.toLowerCase();
      const hash = /0x[a-f0-9]{64}/i.exec(latest)?.[0];
      const aboutDeposit =
        /deposit|arriv|usdt|btc|eth\b|pending|reflect|credited|landed|sent|transferred|never (show|enter)|wallet|confirmations does my/.test(text);
      const question = /^(what|which|how|where|is there|abeg which)\b/.test(text) && !/\bmy\b/.test(text);

      if (question) {
        if (!thisTurn.has("search_help")) return call("search_help", { query: latest });
        const articles = (seen.get("search_help") ?? []) as { id: string; body: string }[];
        if (articles.length === 0) {
          return decide({ step: "handover", cause: "other", summary: "Question not covered by help content: " + latest });
        }
        return decide({ step: "answer", cause: "info.general", reply: articles[0].body, source_article_id: articles[0].id });
      }

      if (/lost (my )?(phone|device)|2fa|two[- ]factor|authenticator|my codes|forgot|password|locked out|can'?t (log|sign) ?in/.test(text)) {
        if (!thisTurn.has("search_help")) return call("search_help", { query: latest });
        const articles = (seen.get("search_help") ?? []) as { id: string; body: string }[];
        if (articles.length === 0) {
          return decide({ step: "handover", cause: "account.access", summary: "Customer cannot get into their account and no help article covers a reset: " + latest });
        }
        return decide({ step: "answer", cause: "account.reset_help", reply: articles[0].body, source_article_id: articles[0].id });
      }

      if (hash || aboutDeposit) {
        if (!seen.has("get_deposits")) return call("get_deposits");
        const deposits = (seen.get("get_deposits") ?? []) as any[];
        if (hash && !thisTurn.has("lookup_transaction")) return call("lookup_transaction", { hash });

        if (hash) {
          const tx = seen.get("lookup_transaction") ?? {};
          const credited = deposits.find((d) => d.txHash?.toLowerCase() === hash.toLowerCase() && d.status === "credited");
          if (credited) {
            return decide({
              step: "check",
              cause: "deposit.credited",
              reply: `That deposit of ${credited.amount} ${credited.asset} has been credited to your account.`,
            });
          }
          if (!tx.found) {
            return decide({
              step: "ask",
              cause: "deposit.hash_not_found",
              missing_detail: "transaction_hash",
              reply:
                "I couldn't find that transaction hash on the network. Could you copy it again from the wallet or exchange you sent from? I need the exact hash to trace your deposit.",
            });
          }
          if (tx.status === "confirming") {
            return decide({
              step: "check",
              cause: "deposit.still_confirming",
              reply: `Your deposit of ${tx.amount} ${tx.asset} is on its way. It has ${tx.confirmations} of the ${tx.requiredConfirmations} network confirmations it needs, and it is credited once it reaches ${tx.requiredConfirmations}.`,
            });
          }
          if (tx.destination === "customer_address" || tx.destination === "customer_address_different_case") {
            return decide({
              step: "handover",
              cause: "deposit.confirmed_not_credited",
              urgency: "high",
              summary: `Customer reports a missing ${tx.asset} deposit. The transaction is confirmed on chain (${tx.confirmations} confirmations) and went to the customer's deposit address, but no deposit shows on the account. Needs crediting by a person.`,
            });
          }
          return decide({
            step: "handover",
            cause: "deposit.wrong_network_or_address",
            urgency: "high",
            summary: `Customer reports a missing deposit. The transaction is on chain but its destination is "${tx.destination}", so it was not sent to the customer's deposit address on a supported network. Needs a person to assess whether recovery is possible.`,
          });
        }

        const pending = deposits.find((d) => d.status === "pending");
        if (pending) {
          return decide({
            step: "check",
            cause: "deposit.still_confirming",
            reply: `Your deposit of ${pending.amount} ${pending.asset} is on its way. It has ${pending.confirmations} of the ${pending.requiredConfirmations} network confirmations it needs, and it is credited once it reaches ${pending.requiredConfirmations}.`,
          });
        }
        const credited = deposits.find((d) => d.status === "credited");
        if (credited) {
          return decide({
            step: "check",
            cause: "deposit.credited",
            reply: `Your most recent deposit of ${credited.amount} ${credited.asset} has been credited to your account.`,
          });
        }
        return decide({
          step: "ask",
          cause: "deposit.missing_details",
          missing_detail: "transaction_hash",
          reply:
            "I've checked your account and I can't see a deposit there yet. Could you send me the transaction hash from the wallet or exchange you sent from? With it I can trace the transfer on the network.",
        });
      }

      return decide({ step: "handover", cause: "other", summary: "Could not classify the request: " + latest });
    },
  };
}
