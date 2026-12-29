import type { RunWebTask } from "./codemode.ts";

const maximumIcons = 200;
const maximumDownloads = 2;

export function openIcons(runWebTask: RunWebTask) {
  const saved = new Map<string, Promise<Buffer>>();
  const lanes: Promise<unknown>[] = [];
  let started = 0;

  function load(host: string, permission: AbortSignal) {
    const lane = started++ % maximumDownloads;
    const icon = Promise.resolve(lanes[lane]).then(() => runWebTask("icon", host, permission));
    lanes[lane] = icon.catch(() => saved.delete(host));
    return icon;
  }

  return {
    get(host: string, permission: AbortSignal) {
      const known = saved.get(host);
      if (known !== undefined) return known;

      const icon = load(host, permission);
      saved.set(host, icon);
      const [oldest] = saved.keys();
      if (oldest && saved.size > maximumIcons) saved.delete(oldest);
      return icon;
    },
  };
}
