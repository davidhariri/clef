import type { Context } from "@earendil-works/chord";
import {
  type Conversation,
  type ConversationId,
  defineTask,
  type EntryId,
  type Harness,
  type NextTaskState,
  type Storage,
  type SubmissionId,
  type TaskId,
  type TaskRuntime,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Notifications } from "../notifications/index.ts";
import { directInput } from "./direct-input.ts";
import { submitWhenIdle } from "./idle-input.ts";
import { finalMessage } from "./send-message.ts";
import { messageText, privateNote } from "./snapshot.ts";

const maximumAnswer = 16_000;

export type Outcome = {
  status: "done" | "incomplete" | "failed" | "out of time";
  answer?: string;
};

type Phase =
  | {
      phase: "deliver";
    }
  | {
      phase: "report";
      outcome: Outcome;
    }
  | {
      phase: "confirm";
      outcome: Outcome;
      note: SubmissionId;
    };

type Next = NextTaskState<Phase, null>;
type Job = {
  origin: SubmissionId;
};

export type RequestRuntime<Input> = TaskRuntime<Input, Phase, null, object>;

export type Asked = {
  entry?: EntryId;
  outcome: Outcome;
};

type BackgroundRequest<Input extends Job> = {
  name: string;
  reportKey: string;
  prefix: string;
  ask(
    id: TaskId<null>,
    input: Input,
    runtime: RequestRuntime<Input>,
    context: Context,
  ): Promise<Asked>;
  data(
    input: Input,
    outcome: Outcome,
    runtime: RequestRuntime<Input>,
    context: Context,
  ): Promise<string>;
  instruction(input: Input): string;
  noteInstruction: string;
  readyNote(input: Input): string;
  cancel(
    id: TaskId<null>,
    input: Input,
    runtime: RequestRuntime<Input>,
    context: Context,
  ): Promise<void>;
  isDuplicate?(tx: Tx, agent: ConversationId, input: Input, answer: EntryId): Promise<boolean>;
  ended?(tx: Tx, agent: ConversationId, id: TaskId<null>): Promise<void>;
};

const finished: Next = {
  status: "terminal",
  outcome: {
    status: "completed",
    result: null,
  },
};

function reportNext(outcome: Outcome): Next {
  return {
    status: "running",
    checkpoint: {
      phase: "report",
      outcome,
    },
  };
}

function warn(message: string, error: unknown) {
  console.warn(message, error instanceof Error ? error.name : typeof error);
}

export function quoted(value: unknown) {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

export async function readAnswer(
  storage: Storage,
  conversation: ConversationId,
  entry: EntryId,
  context: Context,
): Promise<Asked> {
  const record = await storage.entry(conversation, entry, context);
  const message = record?.entry.model?.[0];
  if (message?.role !== "assistant" || message.stopReason === "error")
    return {
      entry,
      outcome: {
        status: "failed",
      },
    };

  const sent = finalMessage(message);
  const text = (sent ?? messageText(message)).trim();
  const whole = (sent || message.stopReason === "stop") && text.length <= maximumAnswer;
  return {
    entry,
    outcome: {
      status: whole ? "done" : "incomplete",
      answer: text.slice(0, maximumAnswer),
    },
  };
}

export function backgroundRequest<Input extends Job>(
  harness: Harness,
  storage: Storage,
  push: Notifications,
  request: BackgroundRequest<Input>,
) {
  type Runtime = RequestRuntime<Input>;
  const noteKey = `${request.name}-note\n`;

  async function finish(id: TaskId<null>, runtime: Runtime, context: Context) {
    await runtime.commit(async (tx) => {
      await request.ended?.(tx, runtime.conversationId, id);
      return finished;
    }, context);
  }

  async function deliver(id: TaskId<null>, input: Input, runtime: Runtime, context: Context) {
    const { entry, outcome } = await request.ask(id, input, runtime, context);
    await runtime.commit(async (tx) => {
      const agent = runtime.conversationId;
      if (entry !== undefined && (await request.isDuplicate?.(tx, agent, input, entry))) {
        await request.ended?.(tx, agent, id);
        return finished;
      }
      return reportNext(outcome);
    }, context);
  }

  async function mainConversation(runtime: Runtime, context: Context) {
    const main = await harness.conversation(runtime.conversationId, context);
    if (!main) throw new Error("Missing conversation");
    return main;
  }

  async function reportWhenIdle(
    id: TaskId<null>,
    input: Input,
    content: () => Promise<string | undefined>,
    runtime: Runtime,
    context: Context,
  ) {
    const main = await mainConversation(runtime, context);
    const submission = await submitWhenIdle(
      harness,
      main,
      async () => {
        const text = await content();
        if (text === undefined) return;
        return main.submit(
          {
            type: "input",
            requestId: request.reportKey + id,
            whenBusy: "reject",
            content: `${request.prefix}\n${request.instruction(input)}\n${text}`,
          },
          context,
        );
      },
      context,
    );
    if (submission) push.watchFollowUp(submission, input.origin);
    await finish(id, runtime, context);
  }

  async function report(
    id: TaskId<null>,
    input: Input,
    outcome: Outcome,
    runtime: Runtime,
    context: Context,
  ) {
    const data = () => request.data(input, outcome, runtime, context);
    if ((await directInput(runtime, storage, runtime.conversationId, context)) === undefined)
      return reportWhenIdle(id, input, data, runtime, context);

    const main = await mainConversation(runtime, context);
    const note = await main.submit(
      {
        type: "write",
        requestId: noteKey + id,
        entry: {
          kind: privateNote,
          model: [
            {
              role: "user",
              content: `${request.prefix}\n${request.noteInstruction}\n${await data()}`,
              timestamp: runtime.now(),
            },
          ],
        },
      },
      context,
    );
    await runtime.commit(async (tx) => {
      await request.ended?.(tx, runtime.conversationId, id);
      return {
        status: "running",
        checkpoint: {
          phase: "confirm",
          outcome,
          note: note.id,
        },
      };
    }, context);
  }

  async function withdrawNote(conversation: ConversationId, id: TaskId<null>, context: Context) {
    const note = await storage.submissionByRequest(conversation, noteKey + id, context);
    if (note?.status === "queued") await harness.abortSubmission(note.id, context, conversation);
  }

  async function wasRead(main: Conversation, note: EntryId, context: Context) {
    const later = await main.entries(
      {
        minEntryId: note,
      },
      64,
      undefined,
      context,
    );
    return later.items.some(({ id, model }) => {
      const message = model?.[0];
      return (
        id > note &&
        message?.role === "assistant" &&
        message.stopReason !== "error" &&
        message.stopReason !== "aborted"
      );
    });
  }

  async function confirm(
    id: TaskId<null>,
    input: Input,
    {
      outcome,
      note,
    }: Extract<
      Phase,
      {
        phase: "confirm";
      }
    >,
    runtime: Runtime,
    context: Context,
  ) {
    const main = await mainConversation(runtime, context);
    await main.waitForIdle(context);
    await withdrawNote(main.id, id, context);
    const placed = await storage.submission(note, context);
    const unread = async () => {
      if (placed?.status !== "done") return request.data(input, outcome, runtime, context);
      return (await wasRead(main, placed.entry, context)) ? undefined : request.readyNote(input);
    };
    return reportWhenIdle(id, input, unread, runtime, context);
  }

  async function reporting(
    id: TaskId<null>,
    runtime: Runtime,
    context: Context,
    work: () => Promise<unknown>,
  ) {
    try {
      await work();
    } catch (error) {
      if (runtime.signal.aborted) throw error;
      warn("Background report failed", error);
      await finish(id, runtime, context);
    }
  }

  return defineTask<Input, Phase, null>({
    name: request.name,
    version: 1,
    initial: () => ({
      phase: "deliver",
    }),
    phases: {
      async deliver({ id, input }, runtime, context) {
        try {
          await deliver(id, input, runtime, context);
        } catch (error) {
          if (runtime.signal.aborted) throw error;
          warn("Background request failed", error);
          await runtime.commit(
            () =>
              reportNext({
                status: "failed",
              }),
            context,
          );
        }
      },
      report: ({ id, input, state }, runtime, context) =>
        reporting(id, runtime, context, () =>
          report(id, input, state.checkpoint.outcome, runtime, context),
        ),
      confirm: ({ id, input, state }, runtime, context) =>
        reporting(id, runtime, context, () =>
          confirm(id, input, state.checkpoint, runtime, context),
        ),
    },
    async abort({ id, input }, runtime, context) {
      try {
        await request.cancel(id, input, runtime, context);
        await withdrawNote(runtime.conversationId, id, context);
      } catch (error) {
        warn("Background stop failed", error);
      }
      await runtime.commit(async (tx) => {
        await request.ended?.(tx, runtime.conversationId, id);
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
