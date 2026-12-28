import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

type Reply = {
  id?: number;
  result?: unknown;
  error?: {
    message: string;
  };
};

const places = [
  process.env.BROWSER_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];
const flags = [
  "--headless",
  "--remote-debugging-pipe",
  "--no-first-run",
  "--no-default-browser-check",
  "--use-mock-keychain",
  "--window-size=1100,1000",
];

export class Chrome {
  private last = 0;
  private session: string | undefined;
  private readonly waiting = new Map<number, (reply: Reply) => void>();

  private constructor(
    private readonly process: ReturnType<typeof spawn>,
    private readonly directory: string,
  ) {
    let text = "";
    const output = process.stdio[4] as Readable;
    output.setEncoding("utf8");
    output.on("data", (part: string) => {
      const messages = (text + part).split("\0");
      text = messages.pop() ?? "";
      for (const message of messages) this.receive(JSON.parse(message));
    });
  }

  static async start() {
    const path = places.find((place) => place && existsSync(place));
    if (!path) throw new Error("Install Google Chrome or set BROWSER_PATH");

    const directory = await mkdtemp(join(tmpdir(), "homeward-browser-"));
    const child = spawn(
      path,
      [
        ...flags,
        `--user-data-dir=${directory}`,
        "about:blank",
      ],
      {
        stdio: [
          "ignore",
          "ignore",
          "ignore",
          "pipe",
          "pipe",
        ],
      },
    );
    const chrome = new Chrome(child, directory);
    await chrome.newPage();
    return chrome;
  }

  async newPage() {
    const old = await this.targets();
    this.session = undefined;
    const { targetId } = await this.send<{
      targetId: string;
    }>("Target.createTarget", {
      url: "about:blank",
    });
    for (const id of old)
      await this.send("Target.closeTarget", {
        targetId: id,
      });
    const { sessionId } = await this.send<{
      sessionId: string;
    }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    this.session = sessionId;
    await this.send("Page.enable");
  }

  async send<Result = object>(method: string, params: object = {}): Promise<Result> {
    const id = ++this.last;
    const reply = await new Promise<Reply>((resolve) => {
      this.waiting.set(id, resolve);
      (this.process.stdio[3] as Writable).write(
        `${JSON.stringify({
          id,
          method,
          params,
          sessionId: this.session,
        })}\0`,
      );
    });
    if (reply.error) throw new Error(reply.error.message);
    return reply.result as Result;
  }

  async evaluate<Result>(expression: string): Promise<Result> {
    const { result, exceptionDetails } = await this.send<{
      result: {
        value: Result;
      };
      exceptionDetails?: {
        exception?: {
          description?: string;
        };
      };
    }>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? "Page script failed");
    return result.value;
  }

  async stop() {
    const closed = new Promise((resolve) => this.process.once("exit", resolve));
    this.session = undefined;
    void this.send("Browser.close");
    await closed;
    await rm(this.directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
  }

  private async targets() {
    this.session = undefined;
    const { targetInfos } = await this.send<{
      targetInfos: {
        targetId: string;
        type: string;
      }[];
    }>("Target.getTargets");
    return targetInfos.filter(({ type }) => type === "page").map(({ targetId }) => targetId);
  }

  private receive(reply: Reply) {
    if (reply.id === undefined) return;
    this.waiting.get(reply.id)?.(reply);
    this.waiting.delete(reply.id);
  }
}
