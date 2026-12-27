import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  defineExtension,
  type Harness,
  type Registry,
  type Storage,
  type SubmissionId,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Preflight } from "../coding/index.ts";
import { HttpError } from "../http/index.ts";
import type { Notifications } from "../notifications/index.ts";
import type { Catalog } from "./catalog.ts";
import { type Device, messageState } from "./message-state.ts";
import { routineRequestId, routineTask, startRun } from "./routine-run.ts";
import {
  createRoutine,
  findRoutine,
  needsApproval,
  nextRun,
  type Routine,
  type RoutineDraft,
  type RoutineInput,
  routineName,
  routineState,
} from "./routine-state.ts";
import type { Mutate } from "./service.ts";

export type RoutineToggle = {
  id: string;
  enabled: boolean;
  confirmScript?: boolean;
  script?: string;
  timeZone?: string;
  installation?: string;
};

type Change =
  | RoutineDraft
  | RoutineToggle
  | {
      id: string;
      test: true;
    }
  | {
      id: string;
    };

export type Retired = {
  tasks: TaskId<null>[];
  runs: NonNullable<Routine["run"]>[];
};

export type RoutineManager = ReturnType<typeof routines>;

const wakeInterval = 60_000;

function checkZone(item: Routine, { enabled, timeZone }: RoutineToggle) {
  if (!timeZone) return;
  if (!enabled || !item.dailyTime || (item.timeZone && item.timeZone !== timeZone)) {
    throw new HttpError(
      400,
      "invalid_time_zone",
      "Only set timeZone when enabling a local daily routine",
    );
  }
}

function approveScript(item: Routine, reviewed: string | undefined) {
  if (item.script === undefined) return;
  if (reviewed !== undefined && reviewed !== item.script)
    throw new HttpError(409, "script_changed", "Review the latest script before enabling it");
  item.approvedScript = item.script;
}

export function routines(
  harness: Harness,
  storage: Storage,
  registry: Registry,
  catalog: Catalog,
  mutate: Mutate,
  preflight: Preflight,
  push: Notifications,
) {
  const job = routineTask(storage, catalog, mutate, preflight, push);
  registry.install(
    defineExtension({
      name: "routines",
      tasks: [
        job,
      ],
    }),
  );
  let clock: NodeJS.Timeout | undefined;

  function createTask(tx: Tx, { id, agent }: Routine, once: boolean) {
    return tx.createTask(
      job,
      {
        id,
        agent,
        once,
      },
      {
        ownership: {
          kind: "conversation",
        },
        conversationId: Number(agent) as ConversationId,
        background: true,
      },
    );
  }

  function pause(item: Routine, retired: Retired) {
    if (item.task !== undefined && item.task !== item.run?.task) retired.tasks.push(item.task);
    if (item.run && item.status === "checking") retired.tasks.push(item.run.task);
    else if (item.run)
      retired.runs.push({
        ...item.run,
      });
    delete item.task;
    item.nextAt = null;
  }

  async function enable(tx: Tx, item: Routine) {
    if (item.nextAt !== null) return;
    if (needsApproval(item))
      throw new HttpError(400, "confirm_script", "Confirm that the script can run on this server");
    item.nextAt = nextRun(item, Date.now());
    item.task = await createTask(tx, item, false);
  }

  function useLocalZone(item: Routine, timeZone: string | undefined) {
    if (!timeZone || !item.dailyTime || item.timeZone) return;
    item.timeZone = timeZone;
    item.localTime = true;
  }

  async function toggle(tx: Tx, item: Routine, change: RoutineToggle, retired: Retired) {
    checkZone(item, change);
    if (!change.enabled) {
      pause(item, retired);
      delete item.installation;
      return;
    }
    if (item.nextAt !== null) return;

    if (change.confirmScript) approveScript(item, change.script);
    useLocalZone(item, change.timeZone);
    await enable(tx, item);
    if (change.installation) item.installation = change.installation;
  }

  async function test(tx: Tx, item: Routine) {
    if (needsApproval(item))
      throw new HttpError(400, "confirm_script", "Enable the routine once to approve its script");
    if (item.run) throw new HttpError(409, "routine_running", "Wait for the current run to finish");
    startRun(item, await createTask(tx, item, true), Date.now());
  }

  async function remove(tx: Tx, item: Routine, retired: Retired) {
    const state = await tx.doc(routineState);
    pause(item, retired);
    state.items.splice(
      state.items.findIndex((entry) => entry.id === item.id),
      1,
    );
    state.deleted.push(item.id);
  }

  async function apply(tx: Tx, agent: string, change: Change, retired: Retired) {
    const state = await tx.doc(routineState);
    if ("prompt" in change) {
      createRoutine(state, agent, change);
      return;
    }

    const item = findRoutine(state, agent, change.id);
    if ("enabled" in change) await toggle(tx, item, change, retired);
    else if ("test" in change) await test(tx, item);
    else await remove(tx, item, retired);
  }

  function readiness(item: Routine) {
    if (needsApproval(item)) return "approval" as const;
    return item.dailyTime && !item.timeZone ? ("time" as const) : ("on" as const);
  }

  async function activate(tx: Tx, item: Routine, device: Device | undefined) {
    useLocalZone(item, device?.timeZone);
    const ready = readiness(item);
    if (ready !== "on") return ready;
    await enable(tx, item);
    if (device?.installation) item.installation = device.installation;
    return ready;
  }

  async function add(tx: Tx, agent: string, draft: RoutineDraft, input: SubmissionId) {
    const state = await tx.doc(routineState);
    const device = (await tx.doc(messageState, Number(agent) as ConversationId)).device;
    const item = createRoutine(state, agent, draft, input);
    if (item) return activate(tx, item, device);

    const existing = findRoutine(state, agent, draft.id);
    return existing.nextAt === null ? readiness(existing) : ("on" as const);
  }

  async function edit(
    tx: Tx,
    agent: string,
    id: string,
    revise: (item: RoutineInput) => RoutineInput,
    retired: Retired,
  ) {
    const item = findRoutine(await tx.doc(routineState), agent, id);
    const device = (await tx.doc(messageState, Number(agent) as ConversationId)).device;
    const { name, prompt, intervalMinutes, dailyTime, timeZone, script } = item;
    const next = revise(
      JSON.parse(
        JSON.stringify({
          name,
          prompt,
          intervalMinutes,
          dailyTime,
          timeZone,
          script,
        }),
      ),
    );
    const active = item.nextAt !== null;
    if (active) pause(item, retired);
    if (next.timeZone !== timeZone) delete item.localTime;
    for (const key of [
      "name",
      "dailyTime",
      "timeZone",
      "script",
    ] as const)
      delete item[key];
    Object.assign(item, next);

    if (!active) return needsApproval(item) ? ("approval" as const) : ("paused" as const);
    return activate(tx, item, device);
  }

  async function retire({ tasks, runs }: Retired, agent: string) {
    const conversationId = Number(agent) as ConversationId;
    for (const run of runs) {
      const submission = await storage.submissionByRequest(
        conversationId,
        routineRequestId(run.id),
        context,
      );
      if (submission) await harness.abortSubmission(submission.id, context, conversationId);
      else await harness.abortTask(run.task, context);
    }
    await Promise.all(tasks.map((id) => harness.abortTask(id, context)));
  }

  function retireLater(retired: Retired, agent: string) {
    void retire(retired, agent).catch(() => console.warn("Routine cleanup unavailable"));
  }

  async function items(agent: string) {
    const all = (await harness.snapshot(routineState, context))?.items ?? [];
    return all.filter((item) => item.agent === agent);
  }

  function describe(routine: Routine) {
    const {
      agent,
      requestId,
      installation,
      draftInput,
      localTime,
      task,
      run,
      approvedScript,
      ...item
    } = routine;
    return {
      ...item,
      name: routineName(routine),
      needsApproval: needsApproval(routine),
    };
  }

  async function adopt() {
    await harness.commit(async (tx) => {
      for (const item of (await tx.doc(routineState)).items) {
        if (item.nextAt === null || item.task !== undefined) continue;
        if (item.script !== undefined) item.approvedScript = item.script;
        item.task = await createTask(tx, item, false);
      }
    }, context);
  }

  return {
    items,
    add,
    edit,
    async control(
      tx: Tx,
      agent: string,
      id: string,
      action: "pause" | "resume" | "delete" | "test",
      retired: Retired,
    ) {
      const item = findRoutine(await tx.doc(routineState), agent, id);
      if (action === "pause") pause(item, retired);
      else if (action === "delete") await remove(tx, item, retired);
      else if (action === "test") await test(tx, item);
      else {
        const device = (await tx.doc(messageState, Number(agent) as ConversationId)).device;
        return activate(tx, item, device);
      }
      return "done" as const;
    },
    retire: retireLater,
    async start() {
      await adopt();
      clock = setInterval(() => harness.resume(), wakeInterval);
    },
    async cancel(agent: string) {
      const { tasks } = await harness.inspect(context);
      retireLater(
        {
          runs: [],
          tasks: tasks
            .filter(
              ({ record }) =>
                record.kind === job.definition.name && String(record.conversationId) === agent,
            )
            .map(({ record }) => record.id as TaskId<null>),
        },
        agent,
      );
    },
    close() {
      clearInterval(clock);
    },
    async list(agent: string, change?: Change) {
      return mutate(agent, async () => {
        if (!catalog.has(agent))
          throw new HttpError(404, "not_found", "Conversation was not found");
        if (change) {
          const retired: Retired = {
            tasks: [],
            runs: [],
          };
          await harness.commit((tx) => apply(tx, agent, change, retired), context);
          retireLater(retired, agent);
        }

        return (await items(agent)).map(describe);
      });
    },
  };
}
