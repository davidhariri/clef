import type { Context } from "@earendil-works/chord";
import {
  defineExtension,
  GenerationTask,
  type HookApi,
  hook,
  type Storage,
  type SubmissionId,
} from "@earendil-works/pi-durable";
import type { SecretStore } from "../secrets/index.ts";
import { directInput } from "./direct-input.ts";
import type { FetchPicture } from "./pictures.ts";
import { routineTools, withoutRoutineScripts } from "./routine-tools.ts";
import type { RoutineManager } from "./routines.ts";
import { sendMessageTool } from "./send-message.ts";

export type DirectInput = (api: HookApi, context: Context) => Promise<SubmissionId | undefined>;

export function reviewTools(
  storage: Storage,
  isAgent: (id: string) => boolean,
  manager: RoutineManager,
  saved: SecretStore["savedFor"],
  fetchPicture: FetchPicture,
) {
  const direct: DirectInput = async (api, context) =>
    isAgent(String(api.conversationId))
      ? directInput(api, storage, api.conversationId, context)
      : undefined;

  const tools = [
    ...routineTools(direct, manager),
    sendMessageTool(direct, saved, fetchPicture),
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
