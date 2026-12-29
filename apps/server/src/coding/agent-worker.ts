import { mkdirSync, writeSync } from "node:fs";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { type ExecutionError, FileError, type Result } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { type AgentEvent, type AgentRequest, lineReader, pack, unpack } from "./agent-protocol.ts";

type Operation = (...args: unknown[]) => Promise<Result<unknown, FileError | ExecutionError>>;

const [workspace = ".", ...folders] = process.argv.slice(2);
for (const folder of [
  workspace,
  ...folders,
])
  mkdirSync(folder, {
    recursive: true,
    mode: 0o700,
  });

const environment = new NodeExecutionEnv({
  cwd: workspace,
});
const objects = new Map<number, object>();
const running = new Map<number, AbortController>();

function send(event: AgentEvent) {
  const line = Buffer.from(`${JSON.stringify(event)}\n`);
  for (let sent = 0; sent < line.length; ) {
    try {
      sent += writeSync(1, line, sent);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") process.exit(1);
      Bun.sleepSync(1);
    }
  }
}

function argumentsFor(id: number, method: string, args: unknown[]) {
  const values = args.map(unpack);
  if (method !== "exec") return values;

  const [command, options] = values;
  return [
    command,
    {
      ...(options as object),
      onOutput(
        text: string,
        _: unknown,
        {
          stream,
        }: {
          stream: "stdout" | "stderr";
        },
      ) {
        send({
          id,
          text,
          stream,
        });
      },
    },
  ];
}

async function perform({
  id,
  object,
  method,
  args,
}: Extract<
  AgentRequest,
  {
    id: number;
  }
>) {
  const target = object === undefined ? environment : objects.get(object);
  const operation = target && (target as unknown as Record<string, Operation>)[method];
  if (!operation) throw new FileError("invalid", "The file is closed");

  const controller = new AbortController();
  running.set(id, controller);
  try {
    const result = await operation.call(
      target,
      ...argumentsFor(id, method, args),
      withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
    );
    if (method === "close" && object !== undefined) objects.delete(object);
    if (result && !result.ok) return failed(id, result.error);

    const opened = method.startsWith("open");
    if (opened && result) objects.set(id, result.value as object);
    send({
      id,
      opened,
      value: opened ? undefined : pack(result?.value),
    });
  } finally {
    running.delete(id);
  }
}

function failed(id: number, error: Error) {
  const { code, path, spillPath } = error as Partial<FileError & ExecutionError>;
  send({
    id,
    failure: {
      code: code ?? "unknown",
      message: error.message,
      path,
      spillPath,
    },
  });
}

const read = lineReader((line) => {
  const request = JSON.parse(line) as AgentRequest;
  if ("abort" in request) {
    running.get(request.abort)?.abort();
    return;
  }

  perform(request).catch((error: Error) => failed(request.id, error));
});

process.stdin.on("data", read);
process.stdin.on("end", () => {
  for (const controller of running.values()) controller.abort();
  process.exit(0);
});
