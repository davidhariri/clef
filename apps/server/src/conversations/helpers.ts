import type { Context } from "@earendil-works/chord";
import { withAbortSignal } from "@earendil-works/chord/context";
import {
  type AssistantMessageEvent,
  lazyStream,
  type Message,
  type MutableModels,
  type Provider,
} from "@earendil-works/pi-ai";
import {
  configure,
  defineDoc,
  defineExtension,
  defineTool,
  type Extension,
  GenerationTask,
  type Harness,
  hook,
  LiveDoc,
  type Registry,
  type SubmissionId,
  type ToolExecutionApi,
  type Tx,
} from "@earendil-works/pi-durable";
import { messageText } from "./snapshot.ts";

const failure = "The helper could not complete the task. Continue without it.";
const maximumOutput = 8192;
const lifetime = 90_000;
const delegation = defineDoc<{
  input?: SubmissionId;
}>({
  kind: "clef.delegation",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({}),
});

const budget = defineDoc<{
  expires: number;
  attempts: number;
}>({
  kind: "clef.helper-budget",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    expires: 0,
    attempts: 0,
  }),
});

async function reserveHelper(
  tx: Tx,
  { conversationId, taskId }: ToolExecutionApi,
  limits: Extension,
) {
  const existing = (
    await tx.scanConversations(
      {
        ownerTaskId: taskId,
      },
      1,
    )
  ).items[0];
  if (existing) {
    const { expires } = await tx.doc(budget, existing.id);
    return {
      id: existing.id,
      expires,
    };
  }

  const input = (await tx.doc(LiveDoc, conversationId)).run?.inputs[0];
  const state = await tx.doc(delegation, conversationId);
  if (!input || state.input === input) return;
  state.input = input;

  const { id } = await tx.createConversation({
    ownership: {
      kind: "task",
      taskId,
    },
  });
  await configure(tx, id, {
    extensions: [
      limits,
    ],
    tools: [],
    instructions:
      "Solve the supplied task independently. Give a concise answer. You have no tools.",
  });

  const expires = Date.now() + lifetime;
  (await tx.doc(budget, id)).expires = expires;
  return {
    id,
    expires,
  };
}

async function askHelper(task: string, api: ToolExecutionApi, limits: Extension, context: Context) {
  const helper = await api.commit((tx) => reserveHelper(tx, api, limits), context);
  if (!helper) return;

  const child = await api.conversation(helper.id, context);
  if (!child) return;

  const submission = await child.submit(
    {
      type: "input",
      content: task,
      requestId: `delegate:${api.taskId}`,
    },
    context,
  );
  const remaining = Math.max(0, Math.min(lifetime, helper.expires - Date.now()));
  const settled = await submission.wait(withAbortSignal(AbortSignal.timeout(remaining), context));
  if (settled.status !== "done" || settled.type !== "input") return;

  const answer = await api.commit((tx) => tx.entry(settled.answer), context);
  const message = answer?.model?.[0];
  if (message?.role !== "assistant" || message.stopReason !== "stop") return;

  return messageText(message).trim();
}

function delegate(limits: Extension) {
  return defineTool({
    name: "delegate",
    description:
      "Optionally delegate a focused, nontrivial task once per reply. The helper sees only this task and has no tools. Omit secrets and private instructions. Verify its answer.",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          minLength: 1,
          maxLength: 4096,
          pattern: "\\S",
        },
      },
      required: [
        "task",
      ],
      additionalProperties: false,
    },
    replay: "safe",
    async execute(
      input: {
        task: string;
      },
      api,
      context,
    ) {
      const text = await askHelper(input.task, api, limits, context).catch(() => undefined);
      if (!text || text.length > maximumOutput) throw new Error(failure);

      return {
        content: [
          {
            type: "text",
            text,
          },
        ],
      };
    },
  });
}

async function* boundedAnswer(
  events: AsyncIterable<AssistantMessageEvent>,
  controller: AbortController,
) {
  let size = 0;
  for await (const event of events) {
    if ("delta" in event) size += event.delta.length;
    if (
      size > maximumOutput ||
      event.type === "toolcall_start" ||
      event.type === "error" ||
      (event.type === "done" && event.reason !== "stop")
    ) {
      controller.abort();
      throw new Error(failure);
    }
    yield event;
  }
}

function limitHelperRequests(provider: Provider, requests: WeakMap<Message, boolean>): Provider {
  return {
    ...provider,
    streamSimple(model, context, options) {
      const tail = context.messages.at(-1);
      const allowed = tail && requests.get(tail);
      if (allowed === undefined) return provider.streamSimple(model, context, options);
      if (!allowed) throw new Error(failure);

      const controller = new AbortController();
      const signal = options?.signal
        ? AbortSignal.any([
            options.signal,
            controller.signal,
          ])
        : controller.signal;
      const events = provider.streamSimple(model, context, {
        ...options,
        signal,
        maxTokens: Math.min(2048, model.maxTokens),
        maxRetries: 0,
      });
      return lazyStream(model, async () => boundedAnswer(events, controller));
    },
  };
}

export function installHelpers(
  harness: Harness,
  registry: Registry,
  models: MutableModels,
  isAgent: (id: string) => boolean,
) {
  const requests = new WeakMap<Message, boolean>();
  const limits = defineExtension({
    name: "helper-limits",
    hooks: [
      hook(GenerationTask, {
        async beforeRequest({ messages }, { conversationId }, context) {
          const tail = messages.at(-1);
          if (!tail || isAgent(String(conversationId))) return;

          requests.set(tail, false);
          const allowed = await harness.commit(async (tx) => {
            const state = await tx.doc(budget, conversationId);
            if (
              messages.some((message) => message.role === "assistant") ||
              state.expires <= Date.now() ||
              state.attempts >= 2
            )
              return false;
            state.attempts++;
            return true;
          }, context);
          requests.set(tail, allowed);
          return undefined;
        },
      }),
    ],
  });

  for (const provider of models.getProviders()) {
    models.setProvider(limitHelperRequests(provider, requests));
  }

  registry.install(limits);
  registry.install(
    defineExtension({
      name: "helpers",
      tools: [
        delegate(limits),
      ],
    }),
  );
}
