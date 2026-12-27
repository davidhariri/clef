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
import { logWarning } from "../log/index.ts";
import type { Notifications } from "../notifications/index.ts";
import type { Catalog } from "./catalog.ts";
import { type Device, messageState } from "./message-state.ts";
import { routineTask, startRun } from "./routine-run.ts";
import {
  createRoutine,
  findRoutine,
  finishRun,
  needsApproval,
  nextRun,
  type Routine,
  type RoutineDraft,
  type RoutineInput,
  removeRoutine,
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

export type Retired = TaskId<null>[];

export type RoutineManager = ReturnType<typeof routines>;

const wakeInterval = 60_000;

function retimed(item: RoutineInput, next: RoutineInput) {
  return (
    item.intervalMinutes !== next.intervalMinutes ||
    item.dailyTime !== next.dailyTime ||
    item.timeZone !== next.timeZone ||
    item.script !== next.script
  );
}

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
  if (item.script === undefined || !needsApproval(item)) return;
  if (reviewed !== item.script)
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
  const job = routineTask(harness, storage, catalog, mutate, preflight, push);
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

  function endRun(item: Routine, retired: Retired) {
    if (!item.run) return;
    retired.push(item.run.task);
    finishRun(item, item.run.id, "stopped");
  }

  function pause(item: Routine, retired: Retired) {
    if (item.task !== undefined && item.task !== item.run?.task) retired.push(item.task);
    if (!item.run?.sent) endRun(item, retired);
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
    removeRoutine(state, item.id);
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
    const rescheduled = retimed(item, next);
    if (active && rescheduled) pause(item, retired);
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
    return rescheduled ? activate(tx, item, device) : ("on" as const);
  }

  function retire(tasks: Retired) {
    void Promise.all(tasks.map((id) => harness.abortTask(id, context))).catch(() =>
      logWarning("Routine cleanup unavailable"),
    );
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

  async function releaseParked() {
    const { tasks } = await harness.inspect(context);
    const parked = tasks.filter(
      ({ record, state }) =>
        record.kind === job.definition.name &&
        state.kind === "blocked" &&
        state.reason === "restart_limit",
    );
    await Promise.all(parked.map(({ record }) => harness.abortTask(record.id, context)));
  }

  async function endedTasks() {
    const all = (await harness.snapshot(routineState, context))?.items ?? [];
    const ids = new Set<TaskId<null>>();
    for (const { task, run } of all) {
      if (task !== undefined) ids.add(task);
      if (run) ids.add(run.task);
    }

    const ended = new Set<TaskId<null>>();
    for (const id of ids) {
      const task = await harness.getTask(id, context);
      if (!task || task.state.status === "terminal") ended.add(id);
    }
    return ended;
  }

  async function repair() {
    await releaseParked();
    const ended = await endedTasks();
    if (!ended.size) return;

    await harness.commit(async (tx) => {
      for (const item of (await tx.doc(routineState)).items) {
        if (item.run && ended.has(item.run.task)) finishRun(item, item.run.id, "interrupted");
        if (item.nextAt === null || item.task === undefined || !ended.has(item.task)) continue;
        item.task = await createTask(tx, item, false);
      }
    }, context);
  }

  async function maintain() {
    try {
      await repair();
      harness.resume();
    } catch {
      logWarning("Routine repair unavailable");
    }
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
    retire,
    async stop(agent: string) {
      const retired: Retired = [];
      await harness.commit(async (tx) => {
        for (const item of (await tx.doc(routineState)).items) {
          if (item.agent !== agent || !item.run) continue;
          const scheduled = item.task === item.run.task;
          endRun(item, retired);
          if (scheduled) item.task = await createTask(tx, item, false);
        }
      }, context);
      retire(retired);
    },
    async start() {
      await adopt();
      await repair();
      clock = setInterval(() => void maintain(), wakeInterval);
    },
    async cancel(agent: string) {
      const { tasks } = await harness.inspect(context);
      retire(
        tasks
          .filter(
            ({ record }) =>
              record.kind === job.definition.name && String(record.conversationId) === agent,
          )
          .map(({ record }) => record.id as TaskId<null>),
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
          const retired: Retired = [];
          await harness.commit((tx) => apply(tx, agent, change, retired), context);
          retire(retired);
        }

        return (await items(agent)).map(describe);
      });
    },
  };
}
