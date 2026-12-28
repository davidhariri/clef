export type ReplyLink = {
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
export const urlLength = 2048;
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

export function publicLink(value: unknown): value is string {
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

function shortText(value: unknown, limit: number) {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/(?!\p{Join_Control})\p{Cf}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  if (text.length <= limit) return text;

  let clipped = "";
  for (const character of text) {
    if (clipped.length + character.length >= limit) break;
    clipped += character;
  }
  return `${clipped.trimEnd()}…`;
}

function replyLink(value: unknown, index: number): ReplyLink {
  const name = `Link ${index + 1}`;
  if (!value || typeof value !== "object")
    throw new Error(`${name} must be an object with url, title and description.`);

  const { url, imageUrl, title, description } = value as Record<string, unknown>;
  if (!publicLink(url))
    throw new Error(`${name} needs a url that is a full public https:// address.`);

  const link = {
    url,
    title: shortText(title, titleLength),
    description: shortText(description, descriptionLength),
  };
  if (!label(link.title, titleLength)) throw new Error(`${name} needs a title in words.`);
  if (!label(link.description, descriptionLength))
    throw new Error(`${name} needs a description in words.`);
  return {
    ...link,
    ...(publicLink(imageUrl) && {
      imageUrl,
    }),
  };
}

function replyLinks(value: unknown): ReplyLink[] {
  if (!Array.isArray(value) || !value.length || value.length > maxLinks)
    throw new Error(`links must be a list of 1 to ${maxLinks} links.`);

  const links = value.map(replyLink);
  return links.filter(({ url }, index) => links.findIndex((link) => link.url === url) === index);
}

function replyOptions(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length < 2 ||
    value.length > maxOptions ||
    !value.every((option) => label(option, optionLength)) ||
    new Set(value).size !== value.length
  )
    throw new Error(
      `options must be 2 to ${maxOptions} different choices of at most ${optionLength} characters each.`,
    );
  return value;
}

export function richReply(value: unknown): RichReply {
  if (!value || typeof value !== "object") return {};
  return {
    ...("options" in value && {
      options: replyOptions(value.options),
    }),
    ...("links" in value && {
      links: replyLinks(value.links),
    }),
  };
}

export function savedReply<Reply>(read: () => Reply) {
  try {
    return read();
  } catch {
    return;
  }
}

export function textSchema(maxLength: number) {
  return {
    type: "string",
    minLength: 1,
    maxLength,
  };
}

export const optionsSchema = {
  type: "array",
  minItems: 2,
  maxItems: maxOptions,
  items: textSchema(optionLength),
};

export const linksSchema = {
  type: "array",
  minItems: 1,
  maxItems: maxLinks,
  items: {
    type: "object",
    properties: {
      url: textSchema(urlLength),
      imageUrl: {
        ...textSchema(urlLength),
        description:
          "The exact picture address that a tool or page gave for this link, such as a product photo. JPEG, PNG, GIF or WebP. Never guess. Without it, the server tries the picture of the linked page, which some shops refuse.",
      },
      title: textSchema(titleLength),
      description: textSchema(descriptionLength),
    },
    required: [
      "url",
      "title",
      "description",
    ],
    additionalProperties: false,
  },
};
