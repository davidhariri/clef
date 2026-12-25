import type { AssistantMessage } from "@earendil-works/pi-ai";

const emojiPattern = String.raw`^\p{RGI_Emoji}$`;
const emoji = new RegExp(emojiPattern, "v");

export function isReaction(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 32 || /^\p{Emoji_Component}$/u.test(value)) {
    return false;
  }

  return emoji.test(value) || (value.length <= 2 && emoji.test(`${value}\uFE0F`));
}

export function agentReaction(message: AssistantMessage, text: string) {
  const value = text.trim();
  return message.stopReason === "stop" &&
    isReaction(value) &&
    !message.content.some((part) => part.type === "toolCall")
    ? value
    : undefined;
}
