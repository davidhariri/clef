import type { Message } from "@earendil-works/pi-ai";
import { defineTool, LiveDoc } from "@earendil-works/pi-durable";
import {
  type ConnectionManager,
  type ConnectionOffer,
  connectionOffer,
} from "../connections/index.ts";
import { type SecretStore, secretLabels } from "../secrets/index.ts";
import {
  earlierPicture,
  type FetchLinkPictures,
  type FetchPicture,
  type Picture,
} from "./pictures.ts";
import type { DirectInput } from "./review-tools.ts";
import {
  linksSchema,
  optionsSchema,
  publicLink,
  type ReplyLink,
  type RichReply,
  richReply,
  savedReply,
  textSchema,
  urlLength,
} from "./rich-reply.ts";

export const sendMessageName = "send_message";

const maximumText = 2000;
const labelLength = 64;
const fields = new Set([
  "text",
  "image",
  "options",
  "links",
  "secret",
  "connection",
  "final",
]);

export type SecretRequest = ReturnType<typeof secretLabels>;

type Sent = Omit<Outgoing, "image" | "links"> & {
  picture?: Picture;
  links?: SentLink[];
};

export type SentLink = ReplyLink & {
  picture?: Picture;
};

type SavedDetails = Omit<Outgoing, "image"> & {
  picture?: Picture;
  linkPictures?: (Picture | null)[];
};

type Outgoing = RichReply & {
  text: string;
  image?: string;
  secret?: SecretRequest;
  connection?: ConnectionOffer;
  final?: boolean;
};

export function secretRequest(value: unknown): SecretRequest | undefined {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2) return;
  try {
    return secretLabels(value);
  } catch {
    return;
  }
}

function attachments(value: object): Omit<Outgoing, "text" | "image" | "final"> {
  const secret = "secret" in value ? secretRequest(value.secret) : undefined;
  if ("secret" in value && !secret)
    throw new Error("secret takes just a collection and a name, never a value.");

  const connection = "connection" in value ? connectionOffer(value.connection) : undefined;
  if ("connection" in value && !connection)
    throw new Error("connection takes a name, a public https:// url and a brief reason.");

  return {
    ...richReply(value),
    ...(secret && {
      secret,
    }),
    ...(connection && {
      connection,
    }),
  };
}

function outgoing(value: unknown): Outgoing {
  if (!value || typeof value !== "object") throw new Error("Give the message as an object.");
  const unknown = Object.keys(value).find((key) => !fields.has(key));
  if (unknown !== undefined)
    throw new Error(`Unknown field. Use only ${Array.from(fields).join(", ")}.`);

  const written = "text" in value ? value.text : "";
  if (typeof written !== "string" || written.length > maximumText)
    throw new Error(`text must be at most ${maximumText} characters.`);
  if ("image" in value && !publicLink(value.image))
    throw new Error("image must be a direct public HTTPS image address.");
  if ("final" in value && typeof value.final !== "boolean")
    throw new Error("final must be true or false.");

  const text = written.trim();
  if (!(text || "image" in value)) throw new Error("Add text to the message.");
  return {
    text,
    ...("image" in value &&
      publicLink(value.image) && {
        image: value.image,
      }),
    ...attachments(value),
    ...("final" in value &&
      typeof value.final === "boolean" && {
        final: value.final,
      }),
  };
}

function endsTurn({ text, final, options, links, secret, connection }: Outgoing) {
  return final ?? !!(!text || options || links || secret || connection);
}

function withPicture(link: ReplyLink, picture: Picture | null | undefined): SentLink {
  return picture
    ? {
        ...link,
        picture,
      }
    : link;
}

export function withEarlierPictures(links: ReplyLink[]) {
  return links.map((link) =>
    withPicture(link, link.imageUrl ? earlierPicture(link.imageUrl) : null),
  );
}

export function sentMessage(message: Message | undefined): Sent | undefined {
  if (message?.role !== "toolResult" || message.toolName !== sendMessageName || message.isError)
    return;
  const { picture, linkPictures, ...rest } = (message.details ?? {}) as SavedDetails;
  const sent = savedReply(() =>
    outgoing(
      picture
        ? {
            ...rest,
            image: picture.source,
          }
        : rest,
    ),
  );
  if (!sent) return;

  const { image: _, links, ...content } = sent;
  return {
    ...content,
    ...(links && {
      links: linkPictures
        ? links.map((link, index) => withPicture(link, linkPictures[index]))
        : withEarlierPictures(links),
    }),
    ...(picture && {
      picture,
    }),
  };
}

export function sentText({ text }: Pick<Outgoing, "text">) {
  return text || "Sent a picture";
}

export function finalMessage(message: Message | undefined) {
  if (message?.role !== "assistant" || message.stopReason !== "toolUse") return;
  const [call, ...others] = message.content.filter((part) => part.type === "toolCall");
  if (others.length || call?.name !== sendMessageName) return;
  const sent = savedReply(() => outgoing(call.arguments));
  return sent && endsTurn(sent) ? sentText(sent) : undefined;
}

function requireDirect(
  direct: boolean,
  ends: boolean,
  { secret, connection }: Pick<Outgoing, "secret" | "connection">,
) {
  if (!direct && (!ends || secret || connection))
    throw new Error("Updates and forms are only for direct requests. Send one final message.");
}

function receipt(ends: boolean, linkPictures: readonly (Picture | null)[] | undefined) {
  const bare = linkPictures?.filter((picture) => !picture).length;
  return [
    "Sent.",
    ...(bare
      ? [
          `The cards are in the chat, but ${bare} of ${linkPictures?.length} show no picture because none could be loaded.`,
        ]
      : []),
    ends
      ? "Your turn is over."
      : "Continue independent work. Any user reply will arrive as a new message. Finish with a normal reply.",
  ].join(" ");
}

export function sendMessageTool(
  directInput: DirectInput,
  saved: SecretStore["savedFor"],
  fetchPicture: FetchPicture,
  fetchLinkPictures: FetchLinkPictures,
  savedConnection: ConnectionManager["saved"],
) {
  const savedOffer = (connection: ConnectionOffer | undefined) =>
    connection && {
      connection: savedConnection(connection),
    };

  return defineTool({
    name: sendMessageName,
    description: [
      "Send the user a message right now: progress, a question or a result. Use it as often as is useful during longer work. Any reply arrives between your steps, so keep doing independent work and never assume an answer.",
      "Add options for a short menu. A tap sends that option as the user's message, and the menu closes once you or the user send anything else.",
      'Add links to show products, places, articles or anything else with a web page as a row of cards. Each needs its exact https:// url from a tool, a page or the user, a title, and a short description such as the price and why it fits. Copy its picture address into imageUrl when the tool or page that gave you the link also gave one. Otherwise leave imageUrl out, and the server tries the picture of the linked page. Example: {"text":"I would take the first one, it is the lightest.","links":[{"url":"https://shop.example/bottle","imageUrl":"https://shop.example/bottle.jpg","title":"Steel bottle","description":"$37. Slim, matte, 500 ml."}]}',
      "Add image to show a picture or moving GIF from the web in the chat. Use the direct public HTTPS address of a JPEG, PNG, GIF or WebP from the user or a page you read, never a guess. It needs Internet access. Leave out text to show just the picture. You cannot see it, so do not describe it. Each message holds one picture. To show several, set final to false on every one except the last.",
      ...(saved
        ? [
            "Add secret to proactively offer the private Add Secret form when a task calls for a secret, or to check a prior save through your form. It takes public labels only. Once saved, list_secrets gives the variable that commands can use. Never ask for the value in chat.",
          ]
        : []),
      "Add connection to show a card for a remote MCP server with its name, url and a short reason, such as See your open tasks. The user taps Connect or Sign In on it, and you are told when it is done. Set signIn when it is connected and the task needs the user's own account. The card opens the sign-in page, so never write a sign-in link yourself.",
      "A message with options, links, secret, connection or just an image ends your turn, so call no other tool with it. Set final to false to keep working after it. Other messages do not end your turn unless you set final to true. For a plain answer, just reply.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {
        text: {
          type: "string",
          maxLength: maximumText,
        },
        image: textSchema(urlLength),
        options: optionsSchema,
        links: linksSchema,
        ...(saved && {
          secret: {
            type: "object",
            properties: {
              collection: textSchema(labelLength),
              name: textSchema(labelLength),
            },
            required: [
              "collection",
              "name",
            ],
            additionalProperties: false,
          },
        }),
        connection: {
          type: "object",
          properties: {
            name: textSchema(40),
            url: textSchema(urlLength),
            reason: textSchema(80),
            signIn: {
              type: "boolean",
            },
          },
          required: [
            "name",
            "url",
          ],
          additionalProperties: false,
        },
        final: {
          type: "boolean",
        },
      },
      additionalProperties: false,
    },
    replay: "safe",
    executionMode: "sequential",
    prepareArguments(value) {
      const message = outgoing(value);
      if (message.secret && !saved) throw new Error("This server cannot save secrets.");
      return {
        ...message,
        final: endsTurn(message),
      };
    },
    async execute({ final, image, ...message }: Outgoing, api, context) {
      const live = await api.snapshot(LiveDoc, api.conversationId, context);
      const ends = final === true && live?.tools?.length === 1;
      const direct = await directInput(api, context);
      requireDirect(direct !== undefined, ends, message);

      const agent = String(api.conversationId);
      const { secret, connection, links } = message;
      if (secret && saved?.(agent, secret.collection, secret.name))
        return {
          output: [
            {
              type: "text",
              text: "Saved through your form. list_secrets gives the variable for your commands. No message was sent.",
            },
          ],
        };

      const signal = context.abortSignal ?? new AbortController().signal;
      const [picture, linkPictures] = await Promise.all([
        image ? fetchPicture(agent, image, signal) : undefined,
        links ? fetchLinkPictures(agent, links, signal) : undefined,
      ]);

      return {
        output: [
          {
            type: "text",
            text: receipt(ends, linkPictures),
          },
        ],
        details: {
          ...message,
          ...savedOffer(connection),
          ...(picture && {
            picture,
          }),
          ...(linkPictures && {
            linkPictures,
          }),
          ...(ends && {
            final: true,
          }),
        },
        ...(ends && {
          control: {
            terminate: true,
          },
        }),
      };
    },
  });
}
