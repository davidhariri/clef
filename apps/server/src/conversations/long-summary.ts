import type { Api, AssistantMessage, Message, Model, Models } from "@earendil-works/pi-ai";
import { AgentDoc, CompactionTask, defineExtension, hook } from "@earendil-works/pi-durable";
import { logWarning } from "../log/index.ts";

const longestResult = 2000;
const longestSummary = 4096;
const usualBytesPerToken = 2.5;
const fewestBytesPerToken = 2;

const system = `You summarize a conversation between a user and an AI assistant, one part at a time.
Do not continue the conversation or answer questions in it. Output only the summary.
Another model will use the summary to continue the work. Keep the goal, the user's preferences and limits, what is done, what is in progress, decisions, next steps, and exact names, paths and numbers.
If there is a summary so far, keep what still matters from it and add the new part.`;

function contentText(content: Message["content"]) {
  if (typeof content === "string") return content;
  return content
    .flatMap((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "toolCall") return `${block.name}(${JSON.stringify(block.arguments)})`;
      return [];
    })
    .join("\n");
}

function line(message: Message) {
  if (message.role === "system") return "";
  const text = contentText(message.content);
  if (!text) return "";
  if (message.role === "toolResult") return `[Tool result]: ${text.slice(0, longestResult)}`;
  return `[${message.role === "user" ? "User" : "Assistant"}]: ${text}`;
}

function divide(text: string, size: number) {
  const bytes = Buffer.from(text);
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; ) {
    let end = Math.min(start + size, bytes.length);
    while (end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
    parts.push(bytes.toString("utf8", start, end));
    start = end;
  }
  return parts;
}

function answer(message: AssistantMessage) {
  const text = message.content
    .flatMap((block) => (block.type === "text" ? block.text : []))
    .join("\n")
    .trim();
  if (message.stopReason !== "stop" || !text)
    throw new Error(message.errorMessage ?? `Summary ended with ${message.stopReason}`);
  return text;
}

async function summarize(
  models: Models,
  model: Model<Api>,
  parts: string[],
  instructions: string | undefined,
  maxTokens: number,
  signal: AbortSignal | undefined,
) {
  let summary = "";
  for (const part of parts) {
    const text = [
      summary && `<summary-so-far>\n${summary}\n</summary-so-far>`,
      `<conversation>\n${part}\n</conversation>`,
      "Write the updated summary.",
      instructions && `Additional focus: ${instructions}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    const now = Date.now();
    summary = answer(
      await models.completeSimple(
        model,
        {
          messages: [
            {
              role: "system",
              content: system,
              timestamp: now,
            },
            {
              role: "user",
              content: text,
              timestamp: now,
            },
          ],
        },
        {
          cacheRetention: "none",
          maxTokens,
          ...(signal && {
            signal,
          }),
        },
      ),
    );
  }
  return summary;
}

export const longSummaries = defineExtension({
  name: "long-summaries",
  hooks: [
    hook(CompactionTask, {
      async beforeCompact({ messages, instructions }, api, context) {
        const ref = (await api.snapshot(AgentDoc, api.conversationId, context))?.model;
        const model = ref && api.models.getModel(ref.provider, ref.modelId);
        if (!model || model.contextWindow <= 0) return;

        const maxTokens = Math.min(longestSummary, Math.floor(model.contextWindow / 10));
        const room = model.contextWindow - 3 * maxTokens;
        const text = messages.map(line).filter(Boolean).join("\n\n");
        if (Buffer.byteLength(text) <= room * usualBytesPerToken) return;

        try {
          const parts = divide(text, room * fewestBytesPerToken);
          return {
            summary: await summarize(
              api.models,
              model,
              parts,
              instructions,
              maxTokens,
              context.abortSignal,
            ),
          };
        } catch (error) {
          context.abortSignal?.throwIfAborted();
          logWarning("Could not summarize a long chat in parts", error);
          return;
        }
      },
    }),
  ],
});
