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
  status: "idle" | "responding";
};

export function createSnapshot(view: ConversationView): ConversationSnapshot {
  const messages: ConversationMessage[] = view.entries.flatMap((entry) => {
    const message = entry.model?.[0];

    if (message?.role !== "user" && message?.role !== "assistant") {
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
    messages,
    status: live?.run ? "responding" : "idle",
  };
}

function messageText(message: Pick<Message, "content">): string {
  if (typeof message.content === "string") {
    return message.content;
  }

  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}
