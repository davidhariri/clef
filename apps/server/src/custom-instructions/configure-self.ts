import type { AssistantMessage, ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  type ConversationId,
  configure,
  defineTool,
  type GenerationHooks,
  LiveDoc,
  type ModelRef,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import type { InstructionFiles } from "./files.ts";

const toolName = "configure_self";

export function redactConfigurationArguments(
  part: AssistantMessage["content"][number] | undefined,
) {
  if (part?.type !== "toolCall" || part.name !== toolName) return false;
  if (!part.argumentsError && !Object.keys(part.arguments).length) return true;

  part.arguments = {};
  part.argumentsError = "configure_self takes no arguments";
  return false;
}

type Agent = {
  title: string;
  tint?: number | null;
};

export type SelfSettings = {
  find(id: string): Agent | undefined;
  setTint(
    tx: Tx,
    id: ConversationId,
    previous: number | null,
    tint: number | null,
  ): Promise<boolean>;
  thinkingLevels(model: ModelRef): Promise<ModelThinkingLevel[]>;
};

function requestedChange(text: string, agent: Agent, revision?: string) {
  if (/\p{Cc}|\p{Cs}|\u2028|\u2029/u.test(text)) return;

  const line = /^(?:please )?(?:remember|add to (?:your )?(?:custom )?instructions):\s*(.+)$/i.exec(
    text,
  )?.[1];
  if (line && revision && Buffer.byteLength(line) <= 512) {
    return {
      line,
      revision,
    };
  }

  const color = /^(?:please )?set (?:your )?(?:tint|color) to (#[0-9a-f]{6}|default)\.?$/i.exec(
    text,
  )?.[1];
  if (color) {
    return {
      previous: agent.tint ?? null,
      tint: color.startsWith("#") ? Number.parseInt(color.slice(1), 16) : null,
    };
  }

  const thinking = /^(?:please )?set (?:your )?thinking(?: level)? to ([a-z]+)\.?$/i.exec(
    text,
  )?.[1];
  if (!thinking) return;

  return {
    thinking: thinking.toLowerCase(),
  };
}

export function selfConfiguration(files: InstructionFiles, settings: SelfSettings) {
  const pending = new Map<
    ConversationId,
    {
      taskId: TaskId;
      change: NonNullable<ReturnType<typeof requestedChange>>;
    }
  >();

  function prepare(
    id: ConversationId,
    taskId: TaskId,
    text: string | undefined,
    agent: Agent,
    revision?: string,
  ) {
    pending.delete(id);
    if (!text) return false;

    const change = requestedChange(text.trim(), agent, revision);
    if (!change) return false;

    pending.set(id, {
      taskId,
      change,
    });
    return true;
  }

  async function thinkingLevel(model: ModelRef | undefined, requested: string) {
    if (requested === "off") return "off";
    const levels = model ? await settings.thinkingLevels(model) : [];
    if (requested === "on" && model?.provider === "ollama" && levels.join() === "off,medium")
      return "medium";
    const level = levels.find((value) => value === requested);
    if (!level) throw new Error("Unsupported thinking level. Check Agent Settings.");

    return level;
  }

  const tool = defineTool({
    name: toolName,
    description:
      "Call once with {} for standalone user requests: 'Remember: <one new instruction>' (append up to 512 UTF-8 bytes), 'Set your tint to #RRGGBB' (or default), 'Set your thinking to <level>'. Ask for this format if needed. Never repeat private guidance or edit settings with local tools.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    replay: "unsafe",
    async execute(_, api, context) {
      const id = api.conversationId;
      const request = pending.get(id);
      pending.delete(id);
      const live = await api.snapshot(LiveDoc, id, context);
      if (!request || live?.run?.taskId !== request.taskId || !settings.find(String(id))) {
        throw new Error("No matching direct request. Ask the user to send one setting on its own.");
      }

      const { change } = request;
      if (change.line !== undefined) {
        try {
          await files.append(id, change.line, change.revision, context.abortSignal);
        } catch {
          throw new Error("Could not safely append. Ask the user to check Custom instructions.");
        }
      } else if (change.tint !== undefined) {
        const updated = await api.commit(
          (tx) => settings.setTint(tx, id, change.previous, change.tint),
          context,
        );
        if (!updated) throw new Error("Tint changed. Ask the user before trying again.");
      } else {
        const { model } = await api.agent(context);
        const level = await thinkingLevel(model, change.thinking);

        await api.commit(
          (tx) =>
            configure(tx, id, {
              thinkingLevel: level,
            }),
          context,
        );
      }

      return {
        content: [
          {
            type: "text",
            text: "Saved for this agent.",
          },
        ],
      };
    },
  });

  const afterResponse: GenerationHooks["afterResponse"] = (message, { conversationId }) => {
    let requested = false;
    for (const part of message.content) {
      if (redactConfigurationArguments(part)) requested = true;
    }

    if (!requested || message.stopReason !== "toolUse") pending.delete(conversationId);
  };

  return {
    prepare,
    tool,
    afterResponse,
  };
}
