import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import settings from "../../../../package.json" with { type: "json" };
import { prepareEngine } from "./engine.ts";
import { Ollama } from "./ollama.ts";
import { Agent, Server, type Turn } from "./server.ts";
import { type Grade, tasks } from "./tasks.ts";

type Result = {
  task: string;
  round: number;
  seconds: number;
  grade?: Grade;
  error?: string;
  turns: Turn[];
};
type Score = {
  model: string;
  context: number;
  version: string;
  date: string;
  passed: Record<string, string>;
};

const usage =
  "Usage: bun run eval <ollama model> [--context 32768] [--rounds 3] [--tasks notes,web] [--ollama-port 11434] [--record]\nFor a Mac model: bun run eval <name> --engine <Homeward Engine> --folder <model folder>";
const scoresPath = join(import.meta.dir, "scores.json");

function options() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      context: {
        type: "string",
      },
      rounds: {
        type: "string",
        default: "3",
      },
      tasks: {
        type: "string",
        default: Object.keys(tasks).join(","),
      },
      "ollama-port": {
        type: "string",
        default: "11434",
      },
      engine: {
        type: "string",
      },
      folder: {
        type: "string",
      },
      record: {
        type: "boolean",
        default: false,
      },
    },
  });
  const [model] = positionals;
  const names = values.tasks.split(",");
  const unknown = names.filter((name) => !Object.hasOwn(tasks, name));
  if (unknown.length) throw new Error(`Unknown task: ${unknown.join(", ")}`);
  if (!model || positionals.length > 1 || !values.engine !== !values.folder) throw new Error(usage);

  return {
    model: values.engine || model.includes(":") ? model : `${model}:latest`,
    context: values.context ? count(values.context) : undefined,
    rounds: count(values.rounds),
    names,
    port: count(values["ollama-port"]),
    record: values.record,
    engine: values.engine,
    folder: values.folder,
  };
}

function prepare({ model, context, port, engine, folder }: ReturnType<typeof options>) {
  return engine && folder
    ? prepareEngine(engine, folder, model, context ?? 32_768)
    : new Ollama(port).prepare(model, context);
}

function count(text: string) {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Error(usage);
  return value;
}

async function attempt(server: Server, task: string, round: number): Promise<Result> {
  const agent = await Agent.create(server, `Eval ${task} ${round}`);
  let outcome: Pick<Result, "grade" | "error">;
  try {
    const grade = await tasks[task]?.(agent, round);
    if (!grade) throw new Error(`Unknown task: ${task}`);
    outcome = grade.invalid
      ? {
          grade,
          error: grade.invalid,
        }
      : {
          grade,
        };
  } catch (error) {
    outcome = {
      error: String(error),
    };
  }
  await agent.remove();

  return {
    task,
    round,
    seconds: agent.turns.reduce((total, { seconds }) => total + seconds, 0),
    turns: agent.turns,
    ...outcome,
    ...modelError(agent.turns),
  };
}

function modelError(turns: Turn[]) {
  const failed = turns.flatMap(({ rows }) => rows).find(({ error }) => error);
  return (
    failed && {
      error: failed.error,
    }
  );
}

function outcome({ grade, error }: Result) {
  if (error) return `NOT COUNTED ${error}`;
  return grade?.pass ? "PASS" : "FAIL";
}

function passed(results: Result[]) {
  const counted = results.filter(({ error }) => !error);
  return `${counted.filter(({ grade }) => grade?.pass).length}/${counted.length}`;
}

function show(scores: Score[]) {
  console.table(
    scores.map(({ model, context, version, passed: byTask }) => ({
      model,
      context,
      version,
      ...byTask,
    })),
  );
}

async function evaluate() {
  const chosen = options();
  const { model, rounds, names, record } = chosen;
  const prepared = await prepare(chosen);
  let server: Server | undefined;

  async function cleanUp() {
    await server?.stop();
    await prepared.close();
  }
  process.once("SIGINT", () => {
    void cleanUp().finally(() => process.exit(130));
  });

  const results: Result[] = [];
  const directory = join(import.meta.dir, "results");
  mkdirSync(directory, {
    recursive: true,
  });
  const date = new Date().toISOString();
  const path = join(directory, `${model}-${date}.jsonl`.replaceAll(/[^\w.-]/g, "-"));

  try {
    server = await Server.start(prepared.name, prepared.port);
    for (let round = 1; round <= rounds; round++) {
      for (const name of names) {
        const result = await attempt(server, name, round);
        results.push(result);
        appendFileSync(path, `${JSON.stringify(result)}\n`);
        console.log(`${name} ${round}: ${outcome(result)} in ${result.seconds.toFixed(1)} s`);
      }
    }
  } finally {
    await cleanUp();
  }

  const score: Score = {
    model,
    context: prepared.context,
    version: settings.version,
    date: date.slice(0, 10),
    passed: Object.fromEntries(
      names.map((name) => [
        name,
        passed(results.filter(({ task }) => task === name)),
      ]),
    ),
  };
  const saved: Score[] = await Bun.file(scoresPath).json();
  show([
    ...saved,
    score,
  ]);
  console.log(`Read the missing-file and web replies in ${path} before you trust their grades.`);
  if (record) {
    await Bun.write(
      scoresPath,
      `${JSON.stringify(
        [
          ...saved,
          score,
        ],
        null,
        2,
      )}\n`,
    );
  }
}

await evaluate();
