import type { Context } from "@earendil-works/chord";
import {
  defineExtension,
  defineTool,
  GenerationTask,
  type HookApi,
  hook,
  LiveDoc,
  type Storage,
  type SubmissionId,
} from "@earendil-works/pi-durable";
import { type SecretStore, secretLabels } from "../secrets/index.ts";
import type { Routine } from "./routine-state.ts";
import { routineTools, withoutRoutineScripts } from "./routine-tools.ts";

export type DirectInput = (api: HookApi, context: Context) => Promise<SubmissionId | undefined>;

export const requestSecretName = "request_secret";

export function secretRequest(value: unknown) {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2) return;
  try {
    return secretLabels(value);
  } catch {
    return;
  }
}

function requestSecret(saved: NonNullable<SecretStore["savedFor"]>, directInput: DirectInput) {
  const label = {
    type: "string",
    minLength: 1,
    maxLength: 64,
  };
  return defineTool({
    name: requestSecretName,
    description:
      "Only when the user wants to store a secret: offer a private form, or check a prior save through your form. Public labels only. Never request a value in chat. Storage only, no access or use.",
    parameters: {
      type: "object",
      properties: {
        collection: label,
        name: label,
      },
      required: [
        "collection",
        "name",
      ],
      additionalProperties: false,
    },
    replay: "safe",
    prepareArguments(value) {
      const labels = secretRequest(value);
      if (!labels) throw new Error("Use just a collection and name, never a value");
      return labels;
    },
    async execute(labels: ReturnType<typeof secretLabels>, api, context) {
      if (!(await directInput(api, context))) throw new Error("Only available for direct requests");
      const stored = saved(String(api.conversationId), labels.collection, labels.name);
      return {
        content: [
          {
            type: "text",
            text: stored
              ? "Saved through your form. You cannot read or use it."
              : "Offer the Add Secret form in your text reply. Not confirmed saved. Do not ask for the value in chat.",
          },
        ],
        ...(!stored && {
          details: labels,
        }),
      };
    },
  });
}

export function reviewTools(
  storage: Storage,
  isAgent: (id: string) => boolean,
  statusOf: (item: Routine) => Promise<string | undefined>,
  saved: SecretStore["savedFor"],
) {
  async function directInput(api: HookApi, context: Context) {
    if (!isAgent(String(api.conversationId))) return;
    const live = await api.snapshot(LiveDoc, api.conversationId, context);
    const input = live?.run?.inputs.at(-1);
    if (input === undefined) return;

    const submission = await storage.submission(input, context);
    if (
      submission?.status === "placed" &&
      submission.requestId &&
      !submission.requestId.includes("\n")
    )
      return input;
    return undefined;
  }

  const tools = routineTools(directInput, statusOf);
  if (saved) tools.push(requestSecret(saved, directInput));
  const names = new Set(tools.map((tool) => tool.name));
  return defineExtension({
    name: "review-tools",
    tools,
    hooks: [
      hook(GenerationTask, {
        async beforeRequest({ messages }, api, context) {
          const allowed = await directInput(api, context);
          return {
            messages: messages.map((message) => {
              if (!allowed && message.role === "system" && message.toolsAdded) {
                return {
                  ...message,
                  toolsAdded: message.toolsAdded.filter((tool) => !names.has(tool.name)),
                };
              }
              return withoutRoutineScripts(message);
            }),
          };
        },
      }),
    ],
  });
}
