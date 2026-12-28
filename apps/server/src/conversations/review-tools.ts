import type { Context } from "@earendil-works/chord";
import {
  defineExtension,
  GenerationTask,
  type HookApi,
  hook,
  type Storage,
  type SubmissionId,
} from "@earendil-works/pi-durable";
import type { ConnectionManager } from "../connections/index.ts";
import type { SecretStore } from "../secrets/index.ts";
import { directInput } from "./direct-input.ts";
import { listSecretsTool } from "./list-secrets.ts";
import type { Pictures } from "./pictures.ts";
import { routineTools, withoutRoutineScripts } from "./routine-tools.ts";
import type { RoutineManager } from "./routines.ts";
import { sendMessageTool } from "./send-message.ts";

export type DirectInput = (api: HookApi, context: Context) => Promise<SubmissionId | undefined>;

export function reviewTools(
  storage: Storage,
  isAgent: (id: string) => boolean,
  manager: RoutineManager,
  { savedFor, available }: Pick<SecretStore, "available" | "savedFor">,
  { save, saveForLinks }: Pick<Pictures, "save" | "saveForLinks">,
  savedConnection: ConnectionManager["saved"],
) {
  const direct: DirectInput = async (api, context) =>
    isAgent(String(api.conversationId))
      ? directInput(api, storage, api.conversationId, context)
      : undefined;

  const tools = [
    ...routineTools(direct, manager),
    sendMessageTool(direct, savedFor, save, saveForLinks, savedConnection),
    ...(available
      ? [
          listSecretsTool(available),
        ]
      : []),
  ];
  return defineExtension({
    name: "review-tools",
    tools,
    hooks: [
      hook(GenerationTask, {
        beforeRequest({ messages }) {
          return {
            messages: messages.map(withoutRoutineScripts),
          };
        },
      }),
    ],
  });
}
