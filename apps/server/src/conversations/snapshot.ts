import type { Message } from "@earendil-works/pi-ai";
import type { ConversationView, LiveState } from "@earendil-works/pi-durable";

export type ConversationMessage = {
  error?: string;
  id: string;
  role: "assistant" | "user";
  state: "complete" | "error" | "streaming";
  text: string;
};

export type ConversationSnapshot = {
  id: string;
  messages: ConversationMessage[];
  title: string;
  status: "idle" | "responding";
};

export function createSnapshot(view: ConversationView, title: string): ConversationSnapshot {
  const messages: ConversationMessage[] = view.entries.flatMap((entry) => {
    const message = entry.model?.[0];

    if (!isChatMessage(message)) {
      return [];
    }

    return [
      {
        ...(message.role === "assistant" && message.errorMessage
          ? {
              error: message.errorMessage,
            }
          : {}),
        id: String(entry.id),
        role: message.role,
        state:
          message.role === "assistant" && message.stopReason === "error"
            ? ("error" as const)
            : ("complete" as const),
        text: messageText(message),
      },
    ];
  });
  const live = view.docs["pi.live"] as LiveState | undefined;
  const partial = live?.generation?.message;

  if (partial?.role === "assistant") {
    messages.push({
      id: "streaming",
      role: "assistant",
      state: "streaming",
      text: messageText(partial),
    });
  }

  return {
    id: String(view.conversation.id),
    title: title || automaticTitle(messages.find((message) => message.role === "user")?.text),
    messages,
    status: live?.run ? "responding" : "idle",
  };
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

export function isChatMessage(message?: Message): message is Extract<
  Message,
  {
    role: "user" | "assistant";
  }
> {
  return (
    message?.role === "user" || (message?.role === "assistant" && message.stopReason !== "toolUse")
  );
}

export function messageText(message: Pick<Message, "content">): string {
  if (typeof message.content === "string") {
    return message.content;
  }

  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}
