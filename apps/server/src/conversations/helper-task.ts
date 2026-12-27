import type { Context } from "@earendil-works/chord";
import { withAbortSignal } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationHandle,
  type ConversationId,
  defineTask,
  type EntryId,
  type Harness,
  type NextTaskState,
  type Storage,
  type SubmissionId,
  type TaskId,
  type TaskRuntime,
} from "@earendil-works/pi-durable";
import type { Notifications } from "../notifications/index.ts";
import { directInput } from "./direct-input.ts";
import { endJobs, helperState, isWorking } from "./helper-state.ts";
import { submitWhenIdle } from "./idle-input.ts";
import { messageState } from "./message-state.ts";
import { reportKey } from "./private-input.ts";
import { helperNote, messageText, offsetMinutes, reportPrefix, userContent } from "./snapshot.ts";

export const helperTaskName = "clef.helper";

const noteKey = `${helperNote}\n`;

export const maximumReplies = 3;

const maximumReport = 16_000;
const graceAfterRestart = 60_000;

export type HelperJob = {
  helper: string;
  conversation: ConversationId;
  message: string;
  origin: SubmissionId;
  replies?: number;
  expires: number;
};

type Outcome = {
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
type Runtime = TaskRuntime<HelperJob, Phase, null, object>;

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

function reportInstruction({ helper, replies = 0 }: HelperJob) {
  const ending =
    "Tell the user what matters from this helper, respecting later user messages and changes of direction. If it needs a decision, ask the user. If it failed or is incomplete, say so. It may have changed files.";
  if (replies >= maximumReplies) return `${ending} Do not use tools or invent missing results.`;
  return `If the helper asks for help and this chat already gives the answer, call helper once with action send and name ${helper} to answer it, and write nothing else. The user does not see that exchange. Never guess, and never approve spending, sharing or deleting for the user. Otherwise: ${ending} To show choices or links, use send_message with final. Do not use other tools or invent missing results.`;
}

const noteInstruction =
  "This helper finished while you were working. This is not a request from the user. Keep doing what the user asked. If the helper asks for help and this chat already gives the answer, answer it with helper send. Before you finish, tell the user what matters from it and ask for any decision that only the user can make. It may have changed files. Never guess or invent missing results.";

function quoted(value: object) {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

export function helperTask(harness: Harness, storage: Storage, push: Notifications) {
  async function answered(
    child: ConversationHandle,
    entry: EntryId,
    context: Context,
  ): Promise<Outcome> {
    const record = await storage.entry(child.id, entry, context);
    const message = record?.entry.model?.[0];
    if (message?.role !== "assistant" || message.stopReason === "error")
      return {
        status: "failed",
      };

    const text = messageText(message).trim();
    const whole = message.stopReason === "stop" && text.length <= maximumReport;
    return {
      status: whole ? "done" : "incomplete",
      answer: text.slice(0, maximumReport),
    };
  }

  async function ask(id: TaskId<null>, input: HelperJob, runtime: Runtime, context: Context) {
    const child = await runtime.conversation(input.conversation, context);
    if (!child) throw new Error("Missing helper");

    const device = (await runtime.snapshot(messageState, runtime.conversationId, context))?.device;
    const submission = await child.submit(
      {
        type: "input",
        content: userContent(input.message, offsetMinutes(device?.timeZone, runtime.now())),
        requestId: `${helperTaskName}\n${id}`,
        whenBusy: "steer",
      },
      context,
    );
    const deadline = AbortSignal.timeout(Math.max(graceAfterRestart, input.expires - Date.now()));
    const settled = await submission
      .wait(withAbortSignal(deadline, context))
      .catch(async (error) => {
        if (runtime.signal.aborted || !deadline.aborted) throw error;
        await child.abort(context);
        return undefined;
      });

    if (!settled)
      return {
        outcome: {
          status: "out of time",
        } satisfies Outcome,
      };
    if (settled.status !== "done" || settled.type !== "input")
      return {
        outcome: {
          status: "failed",
        } satisfies Outcome,
      };
    return {
      entry: settled.answer,
      outcome: await answered(child, settled.answer, context),
    };
  }

  async function deliver(id: TaskId<null>, input: HelperJob, runtime: Runtime, context: Context) {
    const { entry, outcome } = await ask(id, input, runtime, context);
    await runtime.commit(async (tx) => {
      const { helpers } = await tx.doc(helperState, runtime.conversationId);
      const helper = helpers.find(({ conversation }) => conversation === input.conversation);
      if (entry === undefined || !helper) return reportNext(outcome);
      if (helper.reported.includes(entry)) {
        await endJobs(tx, runtime.conversationId, (job) => job === id);
        return finished;
      }

      helper.reported.push(entry);
      return reportNext(outcome);
    }, context);
  }

  async function brief(origin: SubmissionId, context: Context) {
    const submission = await storage.submission(origin, context);
    if (submission?.entry === undefined) return;
    const record = await storage.entry(submission.conversationId, submission.entry, context);
    const message = record?.entry.model?.[0];
    return message?.role === "user" ? messageText(message).slice(0, 4096) : undefined;
  }

  async function reportData(
    input: HelperJob,
    outcome: Outcome,
    runtime: Runtime,
    context: Context,
  ) {
    const state = await runtime.snapshot(helperState, runtime.conversationId, context);
    const others = (state?.helpers ?? []).filter(
      (helper) => isWorking(helper) && helper.conversation !== input.conversation,
    );
    return quoted({
      brief: await brief(input.origin, context),
      helper: input.helper,
      request: input.message,
      ...outcome,
      stillWorking: others.map(({ name }) => name),
    });
  }

  async function mainConversation(runtime: Runtime, context: Context) {
    const main = await harness.conversation(runtime.conversationId, context);
    if (!main) throw new Error("Missing conversation");
    return main;
  }

  async function reportWhenIdle(
    id: TaskId<null>,
    input: HelperJob,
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
            requestId: reportKey + id,
            whenBusy: "reject",
            content: `${reportPrefix}\n${reportInstruction(input)}\n${text}`,
          },
          context,
        );
      },
      context,
    );
    if (submission) push.watchFollowUp(submission, input.origin);
    await runtime.commit(async (tx) => {
      await endJobs(tx, runtime.conversationId, (job) => job === id);
      return finished;
    }, context);
  }

  async function report(
    id: TaskId<null>,
    input: HelperJob,
    outcome: Outcome,
    runtime: Runtime,
    context: Context,
  ) {
    const data = () => reportData(input, outcome, runtime, context);
    if ((await directInput(runtime, storage, runtime.conversationId, context)) === undefined)
      return reportWhenIdle(id, input, data, runtime, context);

    const main = await mainConversation(runtime, context);
    const note = await main.submit(
      {
        type: "write",
        requestId: noteKey + id,
        entry: {
          kind: helperNote,
          model: [
            {
              role: "user",
              content: `${reportPrefix}\n${noteInstruction}\n${await data()}`,
              timestamp: runtime.now(),
            },
          ],
        },
      },
      context,
    );
    await runtime.commit(async (tx) => {
      await endJobs(tx, runtime.conversationId, (job) => job === id);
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
    input: HelperJob,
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
    if (placed?.status !== "done")
      return reportWhenIdle(
        id,
        input,
        () => reportData(input, outcome, runtime, context),
        runtime,
        context,
      );

    return reportWhenIdle(
      id,
      input,
      async () =>
        (await wasRead(main, placed.entry, context))
          ? undefined
          : `The latest report above from ${input.helper} is ready.`,
      runtime,
      context,
    );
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
      warn("Helper report failed", error);
      await runtime.commit(async (tx) => {
        await endJobs(tx, runtime.conversationId, (job) => job === id);
        return finished;
      }, context);
    }
  }

  return defineTask<HelperJob, Phase, null>({
    name: helperTaskName,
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
          warn("Helper failed", error);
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
        const child = await runtime.conversation(input.conversation, context);
        await child?.abort(context);
        await withdrawNote(runtime.conversationId, id, context);
      } catch (error) {
        warn("Helper stop failed", error);
      }
      await runtime.commit(async (tx) => {
        await endJobs(tx, runtime.conversationId, (job) => job === id);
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

export type HelperTask = ReturnType<typeof helperTask>;
