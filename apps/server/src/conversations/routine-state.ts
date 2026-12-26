import { defineDoc } from "@earendil-works/pi-durable";

export type RoutineDraft = {
  id: string;
  prompt: string;
  intervalMinutes: number;
  script?: string;
};

export type Routine = RoutineDraft & {
  agent: string;
  nextAt: number | null;
  installation?: string;
  lastAt?: number;
  requestId?: string;
  status?: "busy" | "unavailable" | "skip" | "scriptError" | "outputLimit" | "timeout" | "error";
};

export type RoutineState = {
  items: Routine[];
  deleted: string[];
};

export const routineState = defineDoc<RoutineState>({
  kind: "clef.routines",
  version: 1,
  scope: "session",
  initial: () => ({
    items: [],
    deleted: [],
  }),
});
