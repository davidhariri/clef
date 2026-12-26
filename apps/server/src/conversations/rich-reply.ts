import type { Message } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import type { DirectInput } from "./review-tools.ts";

type ReplyLink = {
  url: string;
  imageUrl?: string;
  title: string;
  description: string;
};

export type RichReply = {
  options?: string[];
  links?: ReplyLink[];
};

const optionLength = 60;
const titleLength = 80;
const descriptionLength = 160;
const urlLength = 2048;
const maxOptions = 4;
const maxLinks = 5;

function label(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value.length <= limit &&
    value === value.trim() &&
    /[\p{L}\p{N}\p{S}]/u.test(value) &&
    !/[\p{Cc}\p{Zl}\p{Zp}]|(?!\p{Join_Control})\p{Cf}/u.test(value)
  );
}

function publicLink(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > urlLength ||
    !/^https:\/\/[a-z0-9.-]+(?=[/?#]|$)/i.test(value) ||
    /[\s\\\p{Cc}\p{Bidi_Control}]/u.test(value)
  )
    return false;

  const host = URL.parse(value)?.hostname;
  return (
    !!host &&
    host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) &&
    !/(?:^|\.)(?:localhost|local|internal|home|lan|arpa|onion|test|example|invalid|ts\.net)$/.test(
      host,
    )
  );
}

function publicPhoto(value: unknown) {
  return (
    publicLink(value) &&
    !/[?#]/.test(value) &&
    /\.jpe?g$/i.test(value) &&
    URL.parse(value)?.href === value
  );
}

function replyLink(value: unknown): value is ReplyLink {
  return (
    !!value &&
    typeof value === "object" &&
    Object.keys(value).length === ("imageUrl" in value ? 4 : 3) &&
    (!("imageUrl" in value) || publicPhoto(value.imageUrl)) &&
    "title" in value &&
    label(value.title, titleLength) &&
    "description" in value &&
    label(value.description, descriptionLength) &&
    "url" in value &&
    publicLink(value.url)
  );
}

function validOptions(options: unknown): options is string[] {
  return (
    Array.isArray(options) &&
    options.length >= 2 &&
    options.length <= maxOptions &&
    options.every((option) => label(option, optionLength)) &&
    new Set(options).size === options.length
  );
}

export function richReply(value: unknown): RichReply | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  if (Object.keys(value).some((key) => key !== "options" && key !== "links")) return;

  const reply: RichReply = {};
  if ("options" in value) {
    const { options } = value;
    if (!validOptions(options)) return;
    reply.options = options;
  }

  if ("links" in value) {
    const { links } = value;
    if (
      !Array.isArray(links) ||
      !links.length ||
      links.length > maxLinks ||
      !links.every(replyLink) ||
      new Set(links.map((link) => link.url)).size !== links.length
    )
      return;
    reply.links = links;
  }

  return reply.options || reply.links ? reply : undefined;
}

function text(maxLength: number) {
  return {
    type: "string",
    minLength: 1,
    maxLength,
  };
}

const optionSchema = {
  type: "array",
  minItems: 2,
  maxItems: maxOptions,
  items: text(optionLength),
};

export const sendMessageName = "send_message";
const maxMessageLength = 2000;

function outgoingMessage(value: unknown) {
  if (!value || typeof value !== "object" || !("text" in value)) return;
  if (Object.keys(value).some((key) => key !== "text" && key !== "options")) return;
  if (typeof value.text !== "string" || value.text.length > maxMessageLength) return;
  const text = value.text.trim();
  if (!text) return;

  if (!("options" in value))
    return {
      text,
    };
  if (validOptions(value.options))
    return {
      text,
      options: value.options,
    };
  return undefined;
}

export function sentMessage(message: Message | undefined) {
  if (message?.role === "toolResult" && message.toolName === sendMessageName && !message.isError)
    return outgoingMessage(message.details);
  return undefined;
}

export function sendMessageTool(directInput: DirectInput) {
  return defineTool({
    name: sendMessageName,
    description:
      "Send a brief update or question to the user immediately during longer work. Include options for a choice. You can send more as work progresses. Continue independent work without waiting. Never assume an answer or ask for secrets. Use a normal reply to finish.",
    parameters: {
      type: "object",
      properties: {
        text: text(maxMessageLength),
        options: optionSchema,
      },
      required: [
        "text",
      ],
      additionalProperties: false,
    },
    replay: "safe",
    prepareArguments(value) {
      const message = outgoingMessage(value);
      if (!message)
        throw new Error("Use brief text and optionally 2 to 4 distinct, short choices.");
      return message;
    },
    async execute(message: NonNullable<ReturnType<typeof outgoingMessage>>, api, context) {
      if (!(await directInput(api, context))) throw new Error("Only available for direct requests");
      return {
        output: [
          {
            type: "text",
            text: "Sent. Continue independent work. Any user reply will arrive as a new message.",
          },
        ],
        details: message,
      };
    },
  });
}

export const richReplyTool = defineTool({
  name: "rich_reply",
  description:
    "Only for choices or public HTTPS links from the user or sources. Add plain text reply options or links once, then give a standalone text answer.",
  parameters: {
    type: "object",
    properties: {
      options: optionSchema,
      links: {
        type: "array",
        minItems: 1,
        maxItems: maxLinks,
        items: {
          type: "object",
          properties: {
            url: text(urlLength),
            imageUrl: {
              ...text(urlLength),
              description:
                "Optional direct public HTTPS .jpg or .jpeg from the user or source, without query or fragment. Never guess. Only the user can load it.",
            },
            title: text(titleLength),
            description: text(descriptionLength),
          },
          required: [
            "url",
            "title",
            "description",
          ],
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  replay: "safe",
  prepareArguments(value) {
    const reply = richReply(value);
    if (!reply)
      throw new Error(
        "Use distinct, short options or public HTTPS links with titles and descriptions.",
      );
    return reply;
  },
  async execute(reply: RichReply) {
    return {
      output: [
        {
          type: "text",
          text: "Ready. Answer in text now.",
        },
      ],
      details: reply,
    };
  },
});

export const richReplies = defineExtension({
  name: "rich-replies",
  tools: [
    richReplyTool,
  ],
});
