import type { Message } from "@earendil-works/pi-ai";
import { defineTool, LiveDoc } from "@earendil-works/pi-durable";
import {
  type ConnectionManager,
  type ConnectionOffer,
  connectionOffer,
} from "../connections/index.ts";
import { type SecretStore, secretLabels } from "../secrets/index.ts";
import type { FetchPicture, Picture } from "./pictures.ts";
import type { DirectInput } from "./review-tools.ts";
import {
  linksSchema,
  optionsSchema,
  publicLink,
  type RichReply,
  richReply,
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

type Sent = Omit<Outgoing, "image"> & {
  picture?: Picture;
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

function attachments(value: object): Omit<Outgoing, "text" | "image" | "final"> | undefined {
  const rich = {
    ...("options" in value && {
      options: value.options,
    }),
    ...("links" in value && {
      links: value.links,
    }),
  };
  const cards = Object.keys(rich).length ? richReply(rich) : {};
  if (!cards) return;

  const secret = "secret" in value ? secretRequest(value.secret) : undefined;
  const connection = "connection" in value ? connectionOffer(value.connection) : undefined;
  if ("secret" in value && !secret) return;
  if ("connection" in value && !connection) return;
  return {
    ...cards,
    ...(secret && {
      secret,
    }),
    ...(connection && {
      connection,
    }),
  };
}

function outgoing(value: unknown): Outgoing | undefined {
  if (!value || typeof value !== "object") return;
  if (Object.keys(value).some((key) => !fields.has(key))) return;
  const written = "text" in value ? value.text : "";
  if (typeof written !== "string" || written.length > maximumText) return;
  if ("image" in value && !publicLink(value.image)) return;
  if ("final" in value && typeof value.final !== "boolean") return;

  const text = written.trim();
  const attached = attachments(value);
  if (!(text || "image" in value) || !attached) return;
  return {
    text,
    ...("image" in value &&
      publicLink(value.image) && {
        image: value.image,
      }),
    ...attached,
    ...("final" in value &&
      typeof value.final === "boolean" && {
        final: value.final,
      }),
  };
}

function endsTurn({ text, final, options, secret, connection }: Outgoing) {
  return final ?? !!(!text || options || secret || connection);
}

export function sentMessage(message: Message | undefined): Sent | undefined {
  if (message?.role !== "toolResult" || message.toolName !== sendMessageName || message.isError)
    return;
  const { picture, ...rest } = (message.details ?? {}) as Sent;
  const sent = outgoing(
    picture
      ? {
          ...rest,
          image: picture.source,
        }
      : rest,
  );
  if (!sent) return;

  const { image: _, ...content } = sent;
  return {
    ...content,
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
  const sent = outgoing(call.arguments);
  return sent && endsTurn(sent) ? sentText(sent) : undefined;
}

export function sendMessageTool(
  directInput: DirectInput,
  saved: SecretStore["savedFor"],
  fetchPicture: FetchPicture,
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
      "Add options for a short menu. A tap sends that option as the user's message, and the menu closes once you or the user send anything else. Add links for a row of cards with public HTTPS links from the user or sources.",
      "Add image to show a picture or moving GIF from the web in the chat. Use the direct public HTTPS address of a JPEG, PNG, GIF or WebP from the user or a page you read, never a guess. It needs Internet access. Leave out text to show just the picture. You cannot see it, so do not describe it. Each message holds one picture. To show several, set final to false on every one except the last.",
      ...(saved
        ? [
            "Add secret to proactively offer the private Add Secret form when a task calls for a secret, or to check a prior save through your form. It takes public labels only. Once saved, list_secrets gives the variable that commands can use. Never ask for the value in chat.",
          ]
        : []),
      "Add connection to show a card for a remote MCP server with its name, url and a short reason, such as See your open tasks. The user taps Connect or Sign In on it, and you are told when it is done. Set signIn when it is connected and the task needs the user's own account. The card opens the sign-in page, so never write a sign-in link yourself.",
      "A message with options, secret, connection or just an image ends your turn, so call no other tool with it. Set final to false to keep working after it. Other messages do not end your turn unless you set final to true. For a plain answer, just reply.",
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
      if (!message || (message.secret && !saved))
        throw new Error(
          "Use brief text, or a direct public HTTPS image address. Use distinct, short options, or public HTTPS links with titles and descriptions. For a secret, use just a collection and name, never a value. For a connection, use its name, HTTPS address and a brief reason.",
        );
      return {
        ...message,
        final: endsTurn(message),
      };
    },
    async execute({ final, image, ...message }: Outgoing, api, context) {
      const live = await api.snapshot(LiveDoc, api.conversationId, context);
      const ends = final === true && live?.tools?.length === 1;
      const direct = await directInput(api, context);
      if (!direct && (!ends || message.secret || message.connection))
        throw new Error("Updates and forms are only for direct requests. Send one final message.");

      const agent = String(api.conversationId);
      const { secret, connection } = message;
      if (secret && saved?.(agent, secret.collection, secret.name))
        return {
          output: [
            {
              type: "text",
              text: "Saved through your form. list_secrets gives the variable for your commands. No message was sent.",
            },
          ],
        };

      const picture =
        image &&
        (await fetchPicture(agent, image, context.abortSignal ?? new AbortController().signal));

      return {
        output: [
          {
            type: "text",
            text: ends
              ? "Sent. Your turn is over."
              : "Sent. Continue independent work. Any user reply will arrive as a new message. Finish with a normal reply.",
          },
        ],
        details: {
          ...message,
          ...savedOffer(connection),
          ...(picture && {
            picture,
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
