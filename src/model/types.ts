export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export type ModelMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; toolCalls: ToolCall[] }
  | { role: "tool"; results: { id: string; name: string; output: unknown }[] };

export interface ModelRequest {
  system: string;
  messages: ModelMessage[];
  tools: ToolSpec[];
}

/**
 * The only thing the SDK needs from a model: given a prompt and tools, return tool calls.
 * The model must always answer with at least one tool call.
 */
export interface Model {
  name: string;
  complete(req: ModelRequest): Promise<ToolCall[]>;
}
