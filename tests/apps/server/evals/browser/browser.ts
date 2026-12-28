import { join } from "node:path";
import type { Chrome } from "./chrome.ts";

const outline = await Bun.file(join(import.meta.dir, "outline.js")).text();
const pageLimit = 9000;

export type Step = {
  action: string;
  ref?: number | string;
  text?: string;
  submit?: boolean;
  url?: string;
  x?: number;
  y?: number;
};

export class Browser {
  private address = "";
  private lines: string[] = [];

  constructor(
    private readonly chrome: Chrome,
    private readonly changesOnly: boolean,
  ) {}

  async perform(steps: Step[]) {
    const done: string[] = [];
    let page: number | undefined;
    let search: string | undefined;
    for (const step of steps) {
      try {
        const before = await this.location();
        if (step.action === "more") page = Number(step.ref) || 2;
        else if (step.action === "find") search = step.text;
        else if (step.action === "look") await Bun.sleep(1000);
        else await this.act(step);
        await this.settle();
        done.push(`${step.action} ${step.ref ?? step.url ?? step.text ?? ""}: done`);
        if (step.action !== "open" && (await this.location()) !== before && step !== steps.at(-1)) {
          done.push("The page changed, so the remaining steps were skipped.");
          break;
        }
      } catch (error) {
        done.push(`${step.action} ${step.ref ?? ""}: failed, ${String(error).split("\n")[0]}`);
        break;
      }
    }
    return `${done.join("\n")}\n\n${await this.view(page, search)}`;
  }

  async picture() {
    const { data } = await this.chrome.send<{
      data: string;
    }>("Page.captureScreenshot", {
      format: "jpeg",
      quality: 70,
    });
    return data;
  }

  async act({ action, ref, text = "", submit, url, x, y }: Step) {
    if (action === "open") return this.open(url ?? text);
    if (action === "back") return this.chrome.evaluate("history.back()");
    if (action === "select")
      return this.page(`choose(${ref === undefined ? null : Number(ref)},${JSON.stringify(text)})`);
    if (action === "scroll")
      return this.chrome.evaluate(`scrollBy(0,${text === "up" ? -700 : 700})`);
    if (action === "click") {
      const point =
        x === undefined
          ? await this.page<{
              x: number;
              y: number;
            }>(`target(${Number(ref)})`)
          : {
              x,
              y: y ?? 0,
            };
      return this.click(point);
    }
    if (action !== "type") throw new Error(`unknown action ${action}`);
    if (ref !== undefined) await this.page(`clear(${Number(ref)})`);
    await this.chrome.send("Input.insertText", {
      text,
    });
    if (submit) await this.enter();
  }

  private async view(page = 1, search?: string) {
    const lines = await this.page<string[]>("outline()");
    const address = await this.location();
    const title = await this.chrome.evaluate<string>("document.title");
    const head = `Page: ${title} (${address})`;
    const old = this.lines;
    const same = address === this.address;
    this.address = address;
    this.lines = lines;

    if (search !== undefined) {
      const wanted = search.toLowerCase();
      const found = lines.flatMap((line, index) =>
        line.toLowerCase().includes(wanted)
          ? [
              lines.slice(Math.max(0, index - 2), index + 3).join("\n"),
            ]
          : [],
      );
      return `${head}\n${found.length} matches for "${search}"\n${found.slice(0, 12).join("\n---\n")}`;
    }
    if (this.changesOnly && same && old.length && page === 1) {
      const before = new Set(old);
      const now = new Set(lines);
      const added = lines.filter((line) => !before.has(line)).map((line) => `+ ${line}`);
      const removed = old.filter((line) => !now.has(line)).map((line) => `- ${line}`);
      const changes = [
        ...removed,
        ...added,
      ];
      if (!changes.length) return `${head}\nNothing on the page changed.`;
      if (changes.join("\n").length < lines.join("\n").length / 2)
        return `${head}\nChanges, the rest is the same:\n${changes.join("\n")}`;
    }

    const parts = paged(lines);
    const more =
      parts.length > page
        ? `\n(part ${page} of ${parts.length}. Use more with ref ${page + 1}, or find.)`
        : "";
    return `${head}\n${parts[page - 1] ?? "No such part."}${more}`;
  }

  private async open(url: string) {
    const { errorText } = await this.chrome.send<{
      errorText?: string;
    }>("Page.navigate", {
      url,
    });
    if (errorText) throw new Error(errorText);
  }

  private async click({ x, y }: { x: number; y: number }) {
    for (const type of [
      "mousePressed",
      "mouseReleased",
    ])
      await this.chrome.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
      });
  }

  private async enter() {
    for (const type of [
      "keyDown",
      "keyUp",
    ])
      await this.chrome.send("Input.dispatchKeyEvent", {
        type,
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        ...(type === "keyDown" && {
          text: "\r",
        }),
      });
  }

  async settle() {
    await Bun.sleep(60);
    await this.page("settle(300,5000)");
  }

  private location() {
    return this.chrome.evaluate<string>("location.href");
  }

  private async page<Result>(call: string, tries = 3): Promise<Result> {
    try {
      return await this.chrome.evaluate<Result>(`${outline};homeward.${call}`);
    } catch (error) {
      if (tries === 0 || !/context|navigated|body|null/i.test(String(error))) throw error;
      await Bun.sleep(200);
      return this.page(call, tries - 1);
    }
  }
}

function paged(lines: string[]) {
  const parts = [
    "",
  ];
  for (const line of lines) {
    if ((parts.at(-1)?.length ?? 0) + line.length > pageLimit) parts.push("");
    parts[parts.length - 1] += `${line}\n`;
  }
  return parts;
}
