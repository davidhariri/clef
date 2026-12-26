import { defineExtension, defineTool } from "@earendil-works/pi-durable";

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

export function richReply(value: unknown): RichReply | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  if (Object.keys(value).some((key) => key !== "options" && key !== "links")) return;

  const reply: RichReply = {};
  if ("options" in value) {
    const { options } = value;
    if (
      !Array.isArray(options) ||
      options.length < 2 ||
      options.length > maxOptions ||
      !options.every((option) => label(option, optionLength)) ||
      new Set(options).size !== options.length
    )
      return;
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

export const richReplyTool = defineTool({
  name: "rich_reply",
  description:
    "Only for choices or public HTTPS links from the user or sources. Add plain text reply options or links once, then give a standalone text answer.",
  parameters: {
    type: "object",
    properties: {
      options: {
        type: "array",
        minItems: 2,
        maxItems: maxOptions,
        items: text(optionLength),
      },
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
      content: [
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
