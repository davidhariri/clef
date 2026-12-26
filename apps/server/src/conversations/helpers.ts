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
  type ConversationHandle,
  type ConversationId,
  configure,
  defineDoc,
  defineExtension,
  defineTask,
  defineTool,
  type Extension,
  GenerationTask,
  type Harness,
  hook,
  LiveDoc,
  type Registry,
  type Storage,
  type Submission,
  type SubmissionId,
  type TaskId,
  type ToolExecutionApi,
  ToolTask,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Notifications } from "../notifications/index.ts";
import { messageState } from "./message-state.ts";
import { isHelperReport, messageText, reportPrefix } from "./snapshot.ts";

export const reportKey = "clef:helper-report\n";
const failure = "The helper could not complete the task. Continue without it.";
const maximumOutput = 8192;
const lifetime = 90_000;
const delegation = defineDoc<{
  input?: SubmissionId;
  call?: TaskId;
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

type Batch = {
  origin: SubmissionId;
  expires: number;
  tasks: string[];
};

type Helper = {
  id: ConversationId;
  task: string;
};

type Progress =
  | {
      phase: "start";
    }
  | {
      phase: "report";
      helpers: Helper[];
    };

type FollowUpNotifications = Notifications & {
  watchFollowUp?(submission: Submission, origin: SubmissionId): void;
};

async function createHelper(tx: Tx, taskId: TaskId, limits: Extension, expires: number) {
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
  (await tx.doc(budget, id)).expires = expires;
  return id;
}

async function askHelper(
  child: ConversationHandle | undefined,
  task: string,
  expires: number,
  storage: Storage,
  context: Context,
) {
  if (!child) return;

  const submission = await child.submit(
    {
      type: "input",
      content: task,
      requestId: `delegate:${child.id}`,
    },
    context,
  );
  const remaining = Math.max(0, Math.min(lifetime, expires - Date.now()));
  const wait = withAbortSignal(AbortSignal.timeout(remaining), context);
  const settled = await submission.wait(wait).catch(async () => {
    context.abortSignal?.throwIfAborted();
    await child.abort(context);
    return undefined;
  });
  if (settled?.status !== "done" || settled.type !== "input") return;

  const answer = await storage.entry(child.id, settled.answer, context);
  const message = answer?.entry.model?.[0];
  if (message?.role !== "assistant" || message.stopReason !== "stop") return;

  const text = messageText(message).trim();
  return text && text.length <= maximumOutput ? text : undefined;
}

async function brief(storage: Storage, origin: SubmissionId, context: Context) {
  const submission = await storage.submission(origin, context);
  if (submission?.entry === undefined) return;
  const record = await storage.entry(submission.conversationId, submission.entry, context);
  const message = record?.entry.model?.[0];
  return message?.role === "user" ? messageText(message).slice(0, 4096) : undefined;
}

function reporter(limits: Extension, storage: Storage, push: FollowUpNotifications) {
  return defineTask<Batch, Progress, null>({
    name: "clef.helper-report",
    version: 1,
    initial: () => ({
      phase: "start",
    }),
    phases: {
      async start({ id, input }, runtime, context) {
        await runtime.commit(async (tx) => {
          const helpers: Helper[] = [];
          for (const task of input.tasks) {
            helpers.push({
              id: await createHelper(tx, id, limits, input.expires),
              task,
            });
          }
          return {
            status: "running",
            checkpoint: {
              phase: "report",
              helpers,
            },
          };
        }, context);
      },
      async report({ id, input, state }, runtime, context) {
        const { conversationId } = runtime;
        const { helpers } = state.checkpoint;
        let remaining = helpers.length;
        const results = await Promise.all(
          helpers.map(async ({ id, task }) => {
            const child = await runtime.conversation(id, context);
            const answer = await askHelper(child, task, input.expires, storage, context);

            await runtime.commit(async (tx) => {
              const progress = (await tx.doc(messageState, conversationId)).helpers;
              remaining--;
              if (progress && remaining < progress.remaining) progress.remaining = remaining;
              return undefined;
            }, context);

            return {
              task,
              answer: answer ?? failure,
            };
          }),
        );

        const main = await runtime.conversation(conversationId, context);
        if (!main) throw new Error("Missing conversation");
        const data = JSON.stringify({
          brief: await brief(storage, input.origin, context),
          results,
        })
          .replaceAll("<", "\\u003c")
          .replaceAll(">", "\\u003e");
        const submission = await main.submit(
          {
            type: "input",
            requestId: reportKey + id,
            whenBusy: "followUp",
            content: `${reportPrefix}\nGive one verified answer to the original brief, respecting later user messages and changes of direction. Do not use tools or invent missing results.\n${data}`,
          },
          context,
        );
        push.watchFollowUp?.(submission, input.origin);
        await submission.wait(context);

        await runtime.commit(async (tx) => {
          delete (await tx.doc(messageState, conversationId)).helpers;
          return {
            status: "terminal",
            outcome: {
              status: "completed",
              result: null,
            },
          };
        }, context);
      },
    },
    async abort(_, runtime, context) {
      await runtime.commit(async (tx) => {
        delete (await tx.doc(messageState, runtime.conversationId)).helpers;
        return {
          status: "terminal",
          outcome: {
            status: "aborted",
          },
        };
      }, context);
    },
  });
}

async function startBatch(
  tx: Tx,
  api: ToolExecutionApi,
  job: ReturnType<typeof reporter>,
  tasks: string[],
) {
  const { conversationId, taskId } = api;
  const inputs = (await tx.doc(LiveDoc, conversationId)).run?.inputs;
  const origin = inputs?.at(-1);
  const state = await tx.doc(delegation, conversationId);
  if (state.call === taskId) return;

  const messages = await tx.doc(messageState, conversationId);
  if (!origin || !inputs?.[0] || state.input === inputs[0] || messages.helpers) {
    throw new Error("Already delegated. Do not retry or poll.");
  }

  state.input = inputs[0];
  state.call = taskId;
  messages.helpers = {
    remaining: tasks.length,
    total: tasks.length,
  };
  await tx.createTask(
    job,
    {
      origin,
      tasks,
      expires: Date.now() + lifetime,
    },
    {
      ownership: {
        kind: "conversation",
      },
      background: true,
    },
  );
}

function delegate(job: ReturnType<typeof reporter>) {
  return defineTool({
    name: "delegate",
    description:
      "Start one or two independent, nontrivial tasks in parallel in the background. Each helper sees only its task and has no tools. Omit secrets and private instructions. Acknowledge briefly; results arrive together later. Do not poll or invent results.",
    parameters: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 2,
          items: {
            type: "string",
            minLength: 1,
            maxLength: 4096,
            pattern: "\\S",
          },
        },
      },
      required: [
        "tasks",
      ],
      additionalProperties: false,
    },
    replay: "safe",
    prepareArguments(value) {
      if (
        !value ||
        typeof value !== "object" ||
        !("tasks" in value) ||
        !Array.isArray(value.tasks) ||
        value.tasks.some((task) => typeof task !== "string" || task.length > 4096)
      )
        throw new Error("Supply one or two task strings.");
      return value;
    },
    async execute(
      {
        tasks,
      }: {
        tasks: string[];
      },
      api,
      context,
    ) {
      await api.commit((tx) => startBatch(tx, api, job, tasks), context);
      return {
        content: [
          {
            type: "text",
            text: "Started. Acknowledge briefly now and keep chatting. Do not poll or invent answers. A single private report will arrive later.",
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
  storage: Storage,
  push: FollowUpNotifications,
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

  const job = reporter(limits, storage, push);
  registry.install(limits);
  registry.install(
    defineExtension({
      name: "helpers",
      tasks: [
        job,
      ],
      tools: [
        delegate(job),
      ],
      hooks: [
        hook(GenerationTask, {
          beforeRequest({ messages }) {
            const user = messages.findLast((message) => message.role === "user");
            if (!user || !isHelperReport(user)) return;
            return {
              messages: messages.map((message) =>
                message.role === "system" && message.toolsAdded
                  ? {
                      ...message,
                      toolsAdded: [],
                    }
                  : message,
              ),
            };
          },
        }),
        hook(ToolTask, {
          async beforeTool(_, api, context) {
            const live = await api.snapshot(LiveDoc, api.conversationId, context);
            const input = live?.run?.inputs.at(-1);
            if (
              input &&
              (await storage.submission(input, context))?.requestId?.startsWith(reportKey)
            ) {
              return {
                block: "Tools are unavailable for helper reports",
              };
            }
            return undefined;
          },
        }),
      ],
    }),
  );
}
