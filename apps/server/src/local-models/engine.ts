import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { logInfo, logWarning } from "../log/index.ts";

const minute = 60_000;
const startTime = 5 * minute;

export type EngineAddress = {
  baseUrl: string;
  token: string;
};

type Running = {
  id: string;
  idleTime: number;
  process: ChildProcess;
  address: Promise<EngineAddress>;
};

export function modelEngine(path: string) {
  let running: Running | undefined;
  let users = 0;
  let idle: NodeJS.Timeout | undefined;
  let turn: Promise<unknown> = Promise.resolve();
  const waiting: (() => void)[] = [];

  function start(id: string, folder: string, context: number, roomy: boolean): Running {
    const token = randomBytes(32).toString("hex");
    const child = spawn(
      path,
      [
        folder,
        String(context),
      ],
      {
        env: {
          HOMEWARD_ENGINE_TOKEN: token,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
        },
        stdio: [
          "pipe",
          "pipe",
          "pipe",
        ],
      },
    );
    createInterface(child.stderr).on("line", (line) => logInfo(line));

    const address = new Promise<EngineAddress>((resolve, reject) => {
      const timer = setTimeout(() => fail("took too long to start"), startTime);
      function fail(reason: string) {
        clearTimeout(timer);
        logWarning(`The model engine ${reason}`);
        child.kill();
        reject(new Error("The model on this Mac could not start. Try again."));
      }
      child.once("error", () => fail("could not run"));
      child.once("exit", () => fail("stopped"));
      createInterface(child.stdout).once("line", (line) => {
        clearTimeout(timer);
        child.removeAllListeners("exit");
        child.once("exit", () => ended(child));
        resolve({
          baseUrl: `http://127.0.0.1:${JSON.parse(line).port}/v1`,
          token,
        });
      });
    });
    address.catch(() => ended(child));
    return {
      id,
      idleTime: (roomy ? 12 * 60 : 30) * minute,
      process: child,
      address,
    };
  }

  function ended(child: ChildProcess) {
    if (running?.process === child) running = undefined;
  }

  async function stop() {
    clearTimeout(idle);
    const child = running?.process;
    running = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exit = new Promise((resolve) => {
      child.once("exit", resolve);
      child.once("error", resolve);
    });
    child.kill();
    await exit;
  }

  function release() {
    users -= 1;
    if (users) return;
    for (const resolve of waiting.splice(0)) resolve();
    if (!running) return;
    idle = setTimeout(() => void stop(), running.idleTime);
    idle.unref();
  }

  async function free() {
    while (users) await new Promise<void>((resolve) => waiting.push(resolve));
  }

  async function claim(id: string, folder: string, context: number, roomy: boolean) {
    if (running?.id !== id) {
      await free();
      await stop();
      running = start(id, folder, context, roomy);
    }
    clearTimeout(idle);
    users += 1;
    return running;
  }

  return {
    async use(id: string, folder: string, context: number, roomy: boolean) {
      const claimed = turn.then(() => claim(id, folder, context, roomy));
      turn = claimed.catch(() => undefined);
      const { address } = await claimed;
      try {
        return {
          address: await address,
          release,
        };
      } catch (error) {
        release();
        throw error;
      }
    },
    async stop(id?: string) {
      if (id === undefined || running?.id === id) await stop();
    },
  };
}
