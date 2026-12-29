import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type LocalModel, type ModelFile, modelSize } from "./registry.ts";

const spareSpace = 2_000_000_000;
const stalled = 60_000;
const retryDelays = [
  1_000,
  5_000,
  15_000,
  60_000,
];

export class DownloadError extends Error {}

export type Download = {
  source: string;
  model: LocalModel;
  folder: string;
  signal: AbortSignal;
  progress(bytes: number): void;
};

export async function download(options: Download) {
  const { model, folder, signal } = options;
  const partial = partialFolder(folder);
  await mkdir(partial, {
    recursive: true,
  });
  await checkSpace(model, partial);

  let finished = 0;
  for (const file of model.files) {
    const before = finished;
    const path = join(partial, file.name);
    await mkdir(dirname(path), {
      recursive: true,
    });
    await fetchFile(options, file, path, (bytes) => options.progress(before + bytes));
    finished += file.size;
  }
  signal.throwIfAborted();
  await rename(partial, folder);
}

export function partialFolder(folder: string) {
  return `${folder}.partial`;
}

async function sizeOf(path: string) {
  return stat(path).then(
    ({ size }) => size,
    () => 0,
  );
}

async function checkSpace(model: LocalModel, partial: string) {
  const { bavail, bsize } = await statfs(partial);
  const saved = await Promise.all(model.files.map(({ name }) => sizeOf(join(partial, name))));
  const missing = modelSize(model) - saved.reduce((total, size) => total + size, 0);
  const needed = missing + (model.temporarySpace ?? 0) + spareSpace;
  if (bavail * bsize < needed) {
    const gigabytes = Math.ceil(needed / 1_000_000_000);
    throw new DownloadError(`Free up space on this Mac. ${model.name} needs ${gigabytes} GB.`);
  }
}

async function fetchFile(
  options: Download,
  file: ModelFile,
  path: string,
  progress: (bytes: number) => void,
) {
  for (let attempt = 0; ; attempt += 1) {
    const before = await sizeOf(path);
    try {
      if (before < file.size) await receive(options, file, path, before, progress);
      await verify(file, path, options.signal);
      progress(file.size);
      return;
    } catch (error) {
      options.signal.throwIfAborted();
      if ((await sizeOf(path)) > before) attempt = 0;
      const delay = retryDelays[attempt];
      const damaged = error instanceof DownloadError && attempt > 0;
      if (delay === undefined || damaged) throw reported(error);
      await pause(delay, options.signal);
    }
  }
}

async function verify(file: ModelFile, path: string, signal: AbortSignal) {
  if ((await digest(path, signal)) === file.sha256) return;
  await rm(path, {
    force: true,
  });
  throw new DownloadError("The download was damaged. Try again.");
}

function reported(error: unknown) {
  return error instanceof DownloadError
    ? error
    : new DownloadError("The download stopped. Check the internet connection, then try again.");
}

async function receive(
  { source, model, signal }: Download,
  file: ModelFile,
  path: string,
  saved: number,
  progress: (bytes: number) => void,
) {
  const stall = new AbortController();
  const timer = setTimeout(() => stall.abort(), stalled);
  const { repository, revision } = file.from ?? model;
  const response = await fetch(`${source}/${repository}/resolve/${revision}/${file.name}`, {
    headers: {
      "accept-encoding": "identity",
      range: `bytes=${saved}-`,
    },
    signal: AbortSignal.any([
      signal,
      stall.signal,
    ]),
  });
  if (!response.ok || !response.body) {
    clearTimeout(timer);
    throw new Error(`Download answered ${response.status}`);
  }

  const resumed = response.status === 206;
  const output = await open(path, resumed ? "a" : "w", 0o600);
  let received = resumed ? saved : 0;
  try {
    for await (const chunk of response.body) {
      timer.refresh();
      received += chunk.byteLength;
      if (received > file.size) throw new Error("Download is larger than expected");
      await output.writeFile(chunk);
      progress(received);
    }
  } finally {
    clearTimeout(timer);
    await output.close();
  }
  if (received < file.size) throw new Error("Download ended early");
}

async function digest(path: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, {
    highWaterMark: 4 * 1024 * 1024,
    signal,
  }))
    hash.update(chunk);
  return hash.digest("hex");
}

function pause(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    }
    signal.addEventListener("abort", done);
  });
}
