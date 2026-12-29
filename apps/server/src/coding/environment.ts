import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { AgentEnvironment } from "./agent-environment.ts";
import type { AgentProcess } from "./agent-process.ts";

type Exec = ExecutionEnv["exec"];
type Stream = "stdout" | "stderr";

const shortestHidden = 4;

function partialLength(text: string, value: string) {
  for (let length = Math.min(value.length - 1, text.length); length > 0; length--) {
    if (text.endsWith(value.slice(0, length))) return length;
  }
  return 0;
}

function hideValues(values: string[]) {
  let held = "";

  return (text: string, end = false) => {
    const hidden = values.reduce(
      (output, value) => output.replaceAll(value, "[secret]"),
      held + text,
    );
    const kept = end ? 0 : Math.max(0, ...values.map((value) => partialLength(hidden, value)));
    held = hidden.slice(hidden.length - kept);
    return hidden.slice(0, hidden.length - kept);
  };
}

export class SecretExecutionEnv extends AgentEnvironment {
  readonly #secrets: (command: string) => Record<string, string>;

  constructor(
    agent: string,
    cwd: string,
    process: AgentProcess,
    secrets: (command: string) => Record<string, string>,
  ) {
    super(agent, cwd, process);
    this.#secrets = secrets;
  }

  override async exec(...[command, options, context]: Parameters<Exec>): ReturnType<Exec> {
    const secrets = this.#secrets(typeof command === "string" ? command : command.join("\n"));
    if (!Object.keys(secrets).length) return super.exec(command, options, context);

    const { spill: _, window: __, onOutput, ...rest } = options ?? {};
    const values = Object.values(secrets)
      .map((value) => value.trim())
      .filter((value) => value.length >= shortestHidden)
      .sort((a, b) => b.length - a.length);
    const hide = {
      stdout: hideValues(values),
      stderr: hideValues(values),
    };

    function emit(text: string, stream: Stream) {
      if (text)
        onOutput?.(text, context, {
          stream,
        });
    }

    const result = await super.exec(
      command,
      {
        ...rest,
        env: {
          ...secrets,
          ...rest.env,
        },
        onOutput: (text, _, { stream }) => emit(hide[stream](text), stream),
      },
      context,
    );
    if (result.ok || result.error.code !== "callback_error") {
      emit(hide.stdout("", true), "stdout");
      emit(hide.stderr("", true), "stderr");
    }
    return result;
  }
}
