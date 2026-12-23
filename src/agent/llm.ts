import OpenAI from "openai";
import { config } from "../config.ts";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  [extra: string]: unknown; // e.g. Gemini's thought signature, which must be sent back unchanged
}

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolSpec {
  type: "function";
  function: { name: string; description?: string; parameters: Record<string, unknown> };
}

export interface LlmReply {
  content: string;
  toolCalls: ToolCall[];
  usage: { input: number; output: number };
}

export type Llm = (request: {
  messages: ChatMessage[];
  tools: ToolSpec[];
  onText: (delta: string) => void;
}) => Promise<LlmReply>;

/** Streaming client for any OpenAI-compatible endpoint (Gemini, Groq, OpenRouter, ...). */
export function openAiLlm(): Llm | null {
  const { apiKey, baseUrl, model } = config.llm;
  if (!apiKey || !model) return null;
  // Retries wait as long as the provider asks, which matters on rate-limited free tiers.
  const client = new OpenAI({ apiKey, baseURL: baseUrl, maxRetries: 8, timeout: 60_000 });

  return async ({ messages, tools, onText }) => {
    const stream = await client.chat.completions.create({
      model,
      messages: messages as any,
      tools,
      temperature: 0.2,
      ...(config.llm.reasoningEffort ? { reasoning_effort: config.llm.reasoningEffort as "low" } : {}),
      stream: true,
      stream_options: { include_usage: true },
    });
    let content = "";
    const calls: any[] = [];
    const usage = { input: 0, output: 0 };
    for await (const chunk of stream) {
      if (chunk.usage) {
        usage.input = chunk.usage.prompt_tokens;
        usage.output = chunk.usage.completion_tokens;
      }
      const delta: any = chunk.choices[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        content += delta.content;
        onText(delta.content);
      }
      for (const part of delta.tool_calls ?? []) {
        const { index: rawIndex, id, type, function: fn, ...extra } = part;
        // Some providers omit index; a new id then means a new call.
        const index = rawIndex ?? (id && calls.length && calls[calls.length - 1].id !== id ? calls.length : Math.max(calls.length - 1, 0));
        const call = (calls[index] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (id) call.id = id;
        if (fn?.name) call.function.name = fn.name;
        if (fn?.arguments) call.function.arguments += fn.arguments;
        Object.assign(call, extra);
      }
    }
    const toolCalls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
    return { content, toolCalls, usage };
  };
}
