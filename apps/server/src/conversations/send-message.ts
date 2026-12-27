import type { Message } from "@earendil-works/pi-ai";
import { defineTool, LiveDoc } from "@earendil-works/pi-durable";
import { type SecretStore, secretLabels } from "../secrets/index.ts";
import type { DirectInput } from "./review-tools.ts";
import { linksSchema, optionsSchema, type RichReply, richReply, textSchema } from "./rich-reply.ts";

export const sendMessageName = "send_message";

const maximumText = 2000;
const labelLength = 64;
const fields = new Set([
  "text",
  "options",
  "links",
  "secret",
  "final",
]);

export type SecretRequest = ReturnType<typeof secretLabels>;

type Outgoing = RichReply & {
  text: string;
  secret?: SecretRequest;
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

function attachments(value: object): Omit<Outgoing, "text" | "final"> | undefined {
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
  if (!("secret" in value)) return cards;

  const secret = secretRequest(value.secret);
  return (
    secret && {
      ...cards,
      secret,
    }
  );
}

function outgoing(value: unknown): Outgoing | undefined {
  if (!value || typeof value !== "object" || !("text" in value)) return;
  if (Object.keys(value).some((key) => !fields.has(key))) return;
  if (typeof value.text !== "string" || value.text.length > maximumText) return;
  if ("final" in value && typeof value.final !== "boolean") return;

  const text = value.text.trim();
  const attached = attachments(value);
  if (!text || !attached) return;
  return {
    text,
    ...attached,
    ...("final" in value &&
      typeof value.final === "boolean" && {
        final: value.final,
      }),
  };
}

function endsTurn({ final, options, secret }: Outgoing) {
  return final ?? !!(options || secret);
}

export function sentMessage(message: Message | undefined) {
  if (message?.role === "toolResult" && message.toolName === sendMessageName && !message.isError)
    return outgoing(message.details);
  return undefined;
}

export function finalMessage(message: Message | undefined) {
  if (message?.role !== "assistant" || message.stopReason !== "toolUse") return;
  const [call, ...others] = message.content.filter((part) => part.type === "toolCall");
  if (others.length || call?.name !== sendMessageName) return;
  const sent = outgoing(call.arguments);
  return sent && endsTurn(sent) ? sent.text : undefined;
}

export function sendMessageTool(directInput: DirectInput, saved: SecretStore["savedFor"]) {
  return defineTool({
    name: sendMessageName,
    description: [
      "Send the user a message right now: progress, a question or a result. Use it as often as is useful during longer work. Any reply arrives between your steps, so keep doing independent work and never assume an answer.",
      "Add options for a short menu, or links for a row of cards with public HTTPS links from the user or sources.",
      ...(saved
        ? [
            "Add secret to proactively offer the private Add Secret form when a task calls for a secret, or to check a prior save through your form. It takes public labels only. Storage does not grant access or connect a service. Never ask for the value in chat.",
          ]
        : []),
      "A message with options or secret ends your turn, so call no other tool with it. Set final to false to keep working after it. Other messages do not end your turn unless you set final to true. For a plain answer, just reply.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {
        text: textSchema(maximumText),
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
        final: {
          type: "boolean",
        },
      },
      required: [
        "text",
      ],
      additionalProperties: false,
    },
    replay: "safe",
    prepareArguments(value) {
      const message = outgoing(value);
      if (!message || (message.secret && !saved))
        throw new Error(
          "Use brief text. Use distinct, short options, or public HTTPS links with titles and descriptions. For a secret, use just a collection and name, never a value.",
        );
      return {
        ...message,
        final: endsTurn(message),
      };
    },
    async execute({ final, ...message }: Outgoing, api, context) {
      const live = await api.snapshot(LiveDoc, api.conversationId, context);
      const ends = final === true && live?.tools?.length === 1;
      const direct = await directInput(api, context);
      if (!direct && (!ends || message.secret))
        throw new Error("Updates and forms are only for direct requests. Send one final message.");

      const { secret } = message;
      if (secret && saved?.(String(api.conversationId), secret.collection, secret.name))
        return {
          output: [
            {
              type: "text",
              text: "Saved through your form. You cannot read or use it. No message was sent.",
            },
          ],
        };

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
