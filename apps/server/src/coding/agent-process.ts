import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  type AgentEvent,
  type AgentFailure,
  type AgentRequest,
  lineReader,
  pack,
  unpack,
} from "./agent-protocol.ts";

const worker = fileURLToPath(new URL("./agent-worker", import.meta.url));
const idleMilliseconds = 60_000;

export type Answer =
  | {
      value: unknown;
      opened: number | undefined;
    }
  | {
      failure: AgentFailure;
    };

type Call = {
  settle(answer: Answer): void;
  fail(error: Error): void;
  output?: ((text: string, stream: "stdout" | "stderr") => void) | undefined;
};

type Request = {
  object?: number | undefined;
  method: string;
  args: unknown[];
  signal?: AbortSignal | undefined;
  output?: Call["output"];
};

export type AgentProcess = ReturnType<typeof agentProcess>;

export function workerCommand(folders: string[]) {
  return [
    process.execPath,
    "--no-env-file",
    "--no-install",
    worker,
    ...folders,
  ];
}

export function agentProcess(command: () => Promise<string[]>, env: Record<string, string>) {
  const calls = new Map<number, Call>();
  const objects = new Set<number>();
  let child: Promise<ChildProcessWithoutNullStreams> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let lastId = 0;

  function receive(event: AgentEvent) {
    const call = calls.get(event.id);
    if (!call) return;
    if ("text" in event) {
      call.output?.(event.text, event.stream);
      return;
    }

    if (!("failure" in event) && event.opened) objects.add(event.id);
    call.settle(
      "failure" in event
        ? event
        : {
            value: unpack(event.value),
            opened: event.opened ? event.id : undefined,
          },
    );
  }

  function stopped() {
    child = undefined;
    objects.clear();
    for (const call of calls.values())
      call.fail(new Error("The agent's access to its computer stopped"));
  }

  async function start() {
    const [program = "", ...args] = await command();
    const started = spawn(program, args, {
      cwd: "/",
      env,
      stdio: [
        "pipe",
        "pipe",
        "ignore",
      ],
    }) as unknown as ChildProcessWithoutNullStreams;
    const read = lineReader((line) => receive(JSON.parse(line) as AgentEvent));
    started.stdout.on("data", (chunk: Uint8Array) => {
      try {
        read(chunk);
      } catch {
        started.kill("SIGKILL");
      }
    });
    started.stdin.on("error", () => undefined);
    started.on("error", stopped);
    started.on("close", stopped);
    return started;
  }

  async function send(request: AgentRequest) {
    child ??= start().catch((error: unknown) => {
      child = undefined;
      throw error;
    });
    (await child).stdin.write(`${JSON.stringify(request)}\n`);
  }

  function rest() {
    clearTimeout(idle);
    if (calls.size || objects.size) return;
    idle = setTimeout(close, idleMilliseconds);
    idle.unref();
  }

  async function call({ object, method, args, signal, output }: Request): Promise<Answer> {
    clearTimeout(idle);
    const id = ++lastId;
    const answer = Promise.withResolvers<Answer>();
    calls.set(id, {
      settle: answer.resolve,
      fail: answer.reject,
      output,
    });
    const abort = () =>
      void send({
        abort: id,
      });

    try {
      await send({
        id,
        object,
        method,
        args: args.map(pack),
      });
      if (signal?.aborted) abort();
      signal?.addEventListener("abort", abort, {
        once: true,
      });
      return await answer.promise;
    } finally {
      signal?.removeEventListener("abort", abort);
      calls.delete(id);
      if (method === "close" && object !== undefined) objects.delete(object);
      rest();
    }
  }

  async function close() {
    clearTimeout(idle);
    const current = await child?.catch(() => undefined);
    current?.stdin.end();
  }

  return {
    call,
    close,
  };
}
