import type {
  AssistantMessage,
  Message,
  TextContent,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type { ConversationView, LiveState } from "@earendil-works/pi-durable";
import type { Chat } from "./catalog.ts";
import { modelTiming } from "./model-timing.ts";

export type NerdMode = false | "separate" | "paired";

type ToolCall = {
  role: "toolCall";
  name: string;
  result?: string;
  state: "complete" | "error";
};

type PendingCalls = Map<string, ToolCall>;

export type ConversationMessage = {
  id: string;
  state: "complete" | "error" | "streaming";
  text: string;
} & (
  | {
      role: "assistant" | "user";
      error?: string;
    }
  | {
      role: "thinking";
    }
  | ToolCall
  | {
      role: "toolResult";
      name: string;
    }
  | {
      role: "usage";
      input: number;
      output: number;
      cached: number;
      tokensPerSecond?: number;
      turnLatencyMs?: number;
    }
  | {
      role: "cacheBreak";
      previous: number;
      cached: number;
    }
);

export type ConversationSnapshot = {
  id: string;
  messages: ConversationMessage[];
  canGreet?: true;
  title: string;
  status: "idle" | "responding";
};

export function createSnapshot(
  view: ConversationView,
  chat: Chat,
  nerd: NerdMode = false,
): ConversationSnapshot {
  const messages = transcript(view, nerd);
  const live = view.docs["pi.live"] as LiveState | undefined;
  const partial = live?.generation?.message;

  if (!nerd && partial?.role === "assistant") {
    messages.push({
      id: "streaming",
      role: "assistant",
      state: "streaming",
      text: messageText(partial),
    });
  }

  return {
    id: String(view.conversation.id),
    title: chat.title || automaticTitle(messages.find((message) => message.role === "user")?.text),
    messages,
    ...(!view.entries.length && !live?.run
      ? {
          canGreet: true as const,
        }
      : {}),
    status: live?.run ? "responding" : "idle",
  };
}

function transcript(view: ConversationView, nerd: NerdMode) {
  const calls: PendingCalls | undefined = nerd === "paired" ? new Map() : undefined;
  const messages: ConversationMessage[] = [];

  const stats: ChatStats = {
    cached: 0,
    turn: undefined,
  };

  for (const entry of view.entries) {
    const message = entry.model?.[0];
    if (!message) {
      continue;
    }

    const id = String(entry.id);
    if (message.role === "user") {
      stats.turn = message;
    }

    if (nerd && message.role === "assistant") {
      appendModelCall(messages, id, message, stats, calls);
    } else if (nerd && message.role === "toolResult") {
      appendResult(messages, id, message, calls);
    } else if (isChatMessage(message, stats.turn)) {
      messages.push(chatRow(id, message));
    }
  }

  return messages;
}

function appendResult(
  rows: ConversationMessage[],
  id: string,
  message: ToolResultMessage,
  calls?: PendingCalls,
) {
  const call = calls?.get(message.toolCallId);
  const state = message.isError ? "error" : "complete";
  const text = messageText(message);

  if (call && call.name === message.toolName) {
    call.state = state;
    call.result = text;
    calls?.delete(message.toolCallId);
    return;
  }

  rows.push({
    id,
    role: "toolResult",
    name: message.toolName,
    state,
    text,
  });
}

type ChatMessage = Extract<
  Message,
  {
    role: "user" | "assistant";
  }
>;

function chatRow(id: string, message: ChatMessage): ConversationMessage {
  const assistant = message.role === "assistant" ? message : undefined;

  return {
    ...(assistant?.errorMessage
      ? {
          error: assistant.errorMessage,
        }
      : {}),
    id,
    role: message.role,
    state: assistant?.stopReason === "error" ? "error" : "complete",
    text: messageText(message),
  };
}

type ChatStats = {
  cached: number;
  turn: UserMessage | undefined;
};

function appendModelCall(
  rows: ConversationMessage[],
  id: string,
  message: AssistantMessage,
  stats: ChatStats,
  calls?: PendingCalls,
) {
  const { cached: previous, turn } = stats;
  const { input, output, cacheRead: cached, cacheWrite } = message.usage;
  const totalInput = input + cached + cacheWrite;
  const measured =
    totalInput > 0 && message.stopReason !== "error" && message.stopReason !== "aborted";

  if (measured && cached < previous) {
    rows.push({
      id: `${id}:break`,
      role: "cacheBreak",
      state: "complete",
      text: "",
      previous,
      cached,
    });
  }

  appendBlocks(rows, id, message, calls);

  if (isChatMessage(message, turn)) {
    rows.push(chatRow(id, message));
  }

  if (totalInput || output) {
    rows.push({
      id: `${id}:usage`,
      role: "usage",
      state: "complete",
      text: "",
      input: totalInput,
      output,
      cached,
      ...modelTiming(message, turn?.timestamp),
    });
  }

  if (measured) stats.cached = cached;
  if (message.stopReason !== "toolUse") stats.turn = undefined;
}

function appendBlocks(
  rows: ConversationMessage[],
  id: string,
  message: AssistantMessage,
  calls?: PendingCalls,
) {
  for (const [index, part] of message.content.entries()) {
    const block = `${id}:${index}`;
    if (part.type === "thinking" && !part.redacted && part.thinking.trim()) {
      rows.push({
        id: block,
        role: "thinking",
        state: "complete",
        text: part.thinking,
      });
    } else if (part.type === "toolCall") {
      const call: ConversationMessage = {
        id: block,
        role: "toolCall",
        name: part.name,
        state: "complete",
        text:
          part.name === "codemode" && typeof part.arguments.code === "string"
            ? part.arguments.code
            : JSON.stringify(part.arguments, null, 2),
      };
      rows.push(call);
      calls?.set(part.id, call);
    }
  }
}

export function automaticTitle(text?: string): string {
  const line = text?.trim().split(/\r?\n/, 1)[0]?.replace(/\s+/g, " ");

  if (!line) {
    return "New Chat";
  }

  if (line.length <= 52) {
    return line;
  }

  const start = line.slice(0, 51).replace(/[\uD800-\uDBFF]$/, "");
  const boundary = start.lastIndexOf(" ");

  return `${boundary > 28 ? start.slice(0, boundary) : start.trimEnd()}…`;
}

export function isChatMessage(message?: Message, turn?: UserMessage): message is ChatMessage {
  if (message?.role === "user") return !isGreeting(message);
  if (message?.role !== "assistant" || message.stopReason === "toolUse") return false;

  return message.stopReason !== "aborted" || !turn || !isGreeting(turn);
}

const sentPrefix = "[Sent: ";

export const greetingSignal = "<%GREET_ME%>";

export function isGreeting(message: UserMessage) {
  if (!Array.isArray(message.content) || message.content.length !== 3) {
    return false;
  }

  const [stamp, body, signal] = message.content;
  return (
    stamp?.type === "text" &&
    stamp.text.startsWith(sentPrefix) &&
    body?.type === "text" &&
    body.text === "" &&
    signal?.type === "text" &&
    signal.text === greetingSignal
  );
}

export function userContent(text: string, utcOffsetMinutes: number): TextContent[] {
  const local = new Date(Date.now() + utcOffsetMinutes * 60_000);
  const weekday = local.toLocaleDateString("en-US", {
    weekday: "long",
    timeZone: "UTC",
  });
  const date = local.toISOString().slice(0, 19).replace("T", " ");
  const minutes = Math.abs(utcOffsetMinutes);
  const offset = `${utcOffsetMinutes < 0 ? "-" : "+"}${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

  return [
    {
      type: "text",
      text: `${sentPrefix}${weekday}, ${date} UTC${offset}]\n\n`,
    },
    {
      type: "text",
      text,
    },
  ];
}

export function messageText(message: Pick<Message, "role" | "content">): string {
  if (typeof message.content === "string") {
    return message.content;
  }

  if (message.role === "user" && message.content.length === 2) {
    const [stamp, body] = message.content;
    if (stamp?.type === "text" && stamp.text.startsWith(sentPrefix) && body?.type === "text") {
      return body.text;
    }
  }

  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}
