import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { $ } from "bun";

const root = join(import.meta.dir, "../../../..");
const messageLimit = 360;

export type Row = {
  role: string;
  text: string;
  state: string;
  name?: string;
  error?: string;
  requestId?: string;
  rich?: {
    links?: {
      url: string;
      title?: string;
    }[];
  };
};
type Snapshot = {
  status: string;
  helpers?: object;
  messages: Row[];
};
export type Turn = {
  sent: string;
  seconds: number;
  timedOut: boolean;
  rows: Row[];
};
export type Routine = {
  id: string;
  nextAt: number | null;
  dailyTime?: string;
  timeZone?: string;
};

export class Server {
  private constructor(
    private readonly container: string,
    private readonly address: string,
    private readonly token: string,
  ) {}

  static async start(model: string, ollamaPort: number) {
    const token = randomBytes(32).toString("hex");
    const container = `homeward-eval-${process.pid}`;
    const forwarded = ollamaPort !== 11434;
    const environment = {
      ...process.env,
      HOMEWARD_TOKEN: token,
      HOMEWARD_MODEL: `ollama/${model}`,
      HOMEWARD_OLLAMA_HOST: forwarded ? "127.0.0.1" : "host.docker.internal",
    };
    const image = (await $`docker build -q ${root}`.text()).trim();
    await $`docker run -d --rm --name ${container} -p 127.0.0.1::8787 --memory 4g --pids-limit 512 --cap-drop ALL --security-opt no-new-privileges -e HOMEWARD_TOKEN -e HOMEWARD_MODEL -e HOMEWARD_OLLAMA_HOST ${image}`
      .env(environment)
      .quiet();

    try {
      const port = (await $`docker port ${container} 8787/tcp`.text()).trim().split(":").at(-1);
      const server = new Server(container, `http://127.0.0.1:${port}`, token);
      if (forwarded) await server.forward(ollamaPort);
      await server.ready();
      return server;
    } catch (error) {
      await $`docker rm -f -v ${container}`.quiet().nothrow();
      throw error;
    }
  }

  async stop() {
    await $`docker rm -f -v ${this.container}`.quiet().nothrow();
  }

  async shell(script: string, args: string[] = [], input = "") {
    const result =
      await $`docker exec -i ${this.container} sh -c ${script} sh ${args} < ${Buffer.from(input)}`
        .quiet()
        .nothrow();
    return {
      ok: result.exitCode === 0,
      output: result.stdout.toString(),
    };
  }

  async request(method: string, path: string, body?: object, key: string = randomUUID()) {
    const response = await fetch(`${this.address}/v1/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        ...(method === "POST" && {
          "idempotency-key": key,
        }),
      },
      ...(body && {
        body: JSON.stringify(body),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    }
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  }

  async internet(allowed: boolean) {
    await this.request("PATCH", "permissions", {
      internet: allowed,
    });
  }

  private async forward(port: number) {
    const source = await Bun.file(join(import.meta.dir, "forward.ts")).text();
    await this.shell("cat > /tmp/forward.ts", [], source);
    await $`docker exec -d ${this.container} bun /tmp/forward.ts ${port}`.quiet();
  }

  private async ready() {
    const deadline = Date.now() + 30_000;
    while (true) {
      try {
        await this.request("GET", "status");
        return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
      }
      await Bun.sleep(200);
    }
  }
}

export class Agent {
  readonly turns: Turn[] = [];

  private constructor(
    readonly server: Server,
    private readonly id: string,
  ) {}

  static async create(server: Server, title: string) {
    const { id } = await server.request("POST", "conversations", {
      title,
    });
    return new Agent(server, id);
  }

  get workspace() {
    return `/data/agents/${this.id}/workspace`;
  }

  async write(name: string, text: string) {
    const path = `${this.workspace}/${name}`;
    const { ok } = await this.server.shell(
      'mkdir -p "$(dirname "$1")" && cat > "$1"',
      [
        path,
      ],
      text,
    );
    if (!ok) throw new Error(`Could not write ${path}`);
  }

  async read(name: string) {
    const { ok, output } = await this.server.shell('cat "$1"', [
      `${this.workspace}/${name}`,
    ]);
    return ok ? output : undefined;
  }

  async runs(command: string) {
    const { ok } = await this.server.shell(`cd "$1" && timeout 20 ${command}`, [
      this.workspace,
    ]);
    return ok;
  }

  async instructions(): Promise<string> {
    return (await this.request("GET", "custom-instructions")).text;
  }

  async setInstructions(text: string) {
    await this.request("PUT", "custom-instructions", {
      text,
    });
  }

  async routines(): Promise<Routine[]> {
    return (await this.request("GET", "routines")).routines;
  }

  async say(text: string): Promise<Turn> {
    const key = randomUUID();
    const start = performance.now();
    await this.request(
      "POST",
      "messages",
      {
        text,
        utcOffsetMinutes: -300,
        timeZone: "America/New_York",
      },
      key,
    );
    const { finished, seconds } = await this.settle(key, start);
    if (!finished) await this.request("POST", "stop", {});

    const turn = {
      sent: text,
      seconds,
      timedOut: !finished,
      rows: rowsAfter(await this.snapshot(), key),
    };
    this.turns.push(turn);
    return turn;
  }

  async remove() {
    for (const { id } of await this.routines()) await this.request("DELETE", `routines/${id}`);
    await this.request("POST", "stop", {});
    const deadline = Date.now() + 20_000;
    while (true) {
      try {
        await this.server.request("DELETE", `conversations/${this.id}`);
        return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
      }
      await Bun.sleep(1000);
    }
  }

  private async settle(key: string, start: number) {
    let quiet = 0;
    let seconds = 0;
    while (quiet < 5) {
      await Bun.sleep(300);
      const snapshot = await this.snapshot();
      const entered = snapshot.messages.some(({ requestId }) => requestId === key);
      quiet = entered && snapshot.status === "idle" && !snapshot.helpers ? quiet + 1 : 0;
      if (quiet > 1) continue;
      seconds = (performance.now() - start) / 1000;
      if (quiet === 0 && seconds > messageLimit)
        return {
          finished: false,
          seconds,
        };
    }
    return {
      finished: true,
      seconds,
    };
  }

  private snapshot(): Promise<Snapshot> {
    return this.server.request("GET", `conversations/${this.id}?nerd=1`);
  }

  private request(method: string, path: string, body?: object, key?: string) {
    return this.server.request(method, `conversations/${this.id}/${path}`, body, key);
  }
}

function rowsAfter({ messages }: Snapshot, key: string) {
  const sent = messages.findIndex(({ requestId }) => requestId === key);
  return sent === -1 ? [] : messages.slice(sent + 1);
}

export function replyText({ rows }: Turn) {
  return rows
    .filter(({ role }) => role === "assistant")
    .flatMap(({ text, rich }) => [
      text,
      ...(rich?.links ?? []).map(({ url, title }) => `${title ?? ""} ${url}`),
    ])
    .join("\n");
}
