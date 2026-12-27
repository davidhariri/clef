import type { Context } from "@earendil-works/chord";
import { withAbortSignal } from "@earendil-works/chord/context";
import type {
  ConversationId,
  Harness,
  Storage,
  SubmissionId,
  TaskId,
} from "@earendil-works/pi-durable";
import type { Notifications } from "../notifications/index.ts";
import {
  backgroundRequest,
  type Outcome,
  quoted,
  type RequestRuntime,
  readAnswer,
} from "./background-request.ts";
import { endJobs, helperState, isWorking } from "./helper-state.ts";
import { messageState } from "./message-state.ts";
import { reportKey } from "./private-input.ts";
import { messageText, offsetMinutes, reportPrefix, userContent } from "./snapshot.ts";

export const helperTaskName = "clef.helper";

export const maximumReplies = 3;

const graceAfterRestart = 60_000;

export type HelperJob = {
  helper: string;
  conversation: ConversationId;
  message: string;
  origin: SubmissionId;
  replies?: number;
  expires: number;
};

type Runtime = RequestRuntime<HelperJob>;

function reportInstruction({ helper, replies = 0 }: HelperJob) {
  const ending =
    "Tell the user what matters from this helper, respecting later user messages and changes of direction. If it needs a decision, ask the user. If it failed or is incomplete, say so. It may have changed files.";
  if (replies >= maximumReplies) return `${ending} Do not use tools or invent missing results.`;
  return `If the helper asks for help and this chat already gives the answer, call helper once with action send and name ${helper} to answer it, and write nothing else. The user does not see that exchange. Never guess, and never approve spending, sharing or deleting for the user. Otherwise: ${ending} To show choices or links, use send_message with final. Do not use other tools or invent missing results.`;
}

const noteInstruction =
  "This helper finished while you were working. This is not a request from the user. Keep doing what the user asked. If the helper asks for help and this chat already gives the answer, answer it with helper send. Before you finish, tell the user what matters from it and ask for any decision that only the user can make. It may have changed files. Never guess or invent missing results.";

export function helperTask(harness: Harness, storage: Storage, push: Notifications) {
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
    return readAnswer(storage, child.id, settled.answer, context);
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

  return backgroundRequest<HelperJob>(harness, storage, push, {
    name: helperTaskName,
    reportKey,
    prefix: reportPrefix,
    ask,
    data: reportData,
    instruction: reportInstruction,
    noteInstruction,
    readyNote: ({ helper }) => `The latest report above from ${helper} is ready.`,
    async cancel(_, { conversation }, runtime, context) {
      const child = await runtime.conversation(conversation, context);
      await child?.abort(context);
    },
    async isDuplicate(tx, agent, { conversation }, answer) {
      const { helpers } = await tx.doc(helperState, agent);
      const helper = helpers.find((item) => item.conversation === conversation);
      if (!helper) return false;
      if (helper.reported.includes(answer)) return true;
      helper.reported.push(answer);
      return false;
    },
    ended: (tx, agent, id) => endJobs(tx, agent, (job) => job === id),
  });
}

export type HelperTask = ReturnType<typeof helperTask>;
