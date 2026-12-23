import Anthropic from "@anthropic-ai/sdk";
import type { Model, ModelMessage } from "./types.ts";

type Param = Anthropic.Messages.MessageParam;

function toParam(m: ModelMessage): Param {
  if (m.role === "user") return { role: "user", content: m.text };
  if (m.role === "assistant") {
    return {
      role: "assistant",
      content: m.toolCalls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.input })),
    };
  }
  return {
    role: "user",
    content: m.results.map((r) => ({
      type: "tool_result" as const,
      tool_use_id: r.id,
      content: JSON.stringify(r.output),
    })),
  };
}

/** Claude through the Anthropic API. Reads ANTHROPIC_API_KEY and HANDOFF_MODEL from the environment by default. */
export function claudeModel(opts: { apiKey?: string; model?: string; maxTokens?: number } = {}): Model {
  const client = new Anthropic({ apiKey: opts.apiKey ?? process.env.ANTHROPIC_API_KEY });
  const model = opts.model ?? process.env.HANDOFF_MODEL ?? "claude-sonnet-5-6";
  return {
    name: model,
    async complete({ system, messages, tools }) {
      const res = await client.messages.create({
        model,
        max_tokens: opts.maxTokens ?? 1024,
        system,
        tools: tools as Anthropic.Messages.Tool[],
        tool_choice: { type: "any" },
        messages: messages.map(toParam),
      });
      const calls = [];
      for (const block of res.content) {
        if (block.type === "tool_use") {
          calls.push({ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
        }
      }
      return calls;
    },
  };
}
