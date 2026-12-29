import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { totalmem } from "node:os";
import { join } from "node:path";
import { HttpError, sendEmpty, sendJson } from "../http/index.ts";
import { logInfo, logWarning } from "../log/index.ts";
import { DownloadError, download, partialFolder } from "./download.ts";
import { modelEngine } from "./engine.ts";
import { type LocalModel, modelSize, registry } from "./registry.ts";

export type { LocalModel } from "./registry.ts";

export type LocalModelOptions = {
  engine: string;
  memory?: number;
  models?: LocalModel[];
  source?: string;
};

type Installing = {
  downloaded: number;
  controller: AbortController;
  finished: Promise<void>;
};

const root = "/v1/local-models";
const gigabyte = 1024 ** 3;

export async function openLocalModels(directory: string, options?: LocalModelOptions) {
  const memory = options?.memory ?? totalmem();
  const source = options?.source ?? "https://huggingface.co";
  const known = options ? (options.models ?? registry) : [];
  const engine = options && modelEngine(options.engine);
  const folders = join(directory, "models");
  const installed = new Set(known.filter(({ id }) => existsSync(folder(id))).map(({ id }) => id));
  const installing = new Map<string, Installing>();
  const failures = new Map<string, string>();

  if (options)
    await mkdir(folders, {
      recursive: true,
    });
  for (const model of known)
    if (fits(model) && existsSync(partialFolder(folder(model.id)))) install(model);

  function folder(id: string) {
    return join(folders, id);
  }

  function fits(model: LocalModel) {
    return memory >= model.minimumMemoryGB * gigabyte;
  }

  function install(model: LocalModel) {
    const { id } = model;
    if (installed.has(id) || installing.has(id)) return;
    failures.delete(id);

    const controller = new AbortController();
    const entry: Installing = {
      downloaded: 0,
      controller,
      finished: download({
        source,
        model,
        folder: folder(id),
        signal: controller.signal,
        progress(bytes) {
          entry.downloaded = bytes;
        },
      })
        .then(() => {
          installed.add(id);
          logInfo(`Installed ${id}`);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          logWarning(`Could not install ${id}`, error);
          failures.set(
            id,
            error instanceof DownloadError
              ? error.message
              : "The model could not be saved. Try again.",
          );
        })
        .finally(() => installing.delete(id)),
    };
    installing.set(id, entry);
  }

  async function remove({ id }: LocalModel) {
    const current = installing.get(id);
    current?.controller.abort();
    await current?.finished;
    installed.delete(id);
    failures.delete(id);
    await engine?.stop(id);
    for (const path of [
      folder(id),
      partialFolder(folder(id)),
    ])
      await rm(path, {
        recursive: true,
        force: true,
      });
  }

  function state(id: string) {
    const current = installing.get(id);
    if (current)
      return {
        state: "installing",
        downloaded: current.downloaded,
      };
    const message = failures.get(id);
    if (message)
      return {
        state: "failed",
        message,
      };
    return {
      state: installed.has(id) ? "installed" : "available",
    };
  }

  function list() {
    const best = known.find(fits);
    return {
      available: options !== undefined,
      memory,
      models: known.map((model) => ({
        id: model.id,
        name: model.name,
        size: modelSize(model),
        minimumMemory: model.minimumMemoryGB * gigabyte,
        fits: fits(model),
        recommended: model === best,
        ...state(model.id),
      })),
    };
  }

  function named(id: string) {
    const model = known.find((entry) => entry.id === id);
    if (!model) throw new HttpError(404, "model_not_found", "Model was not found");
    return model;
  }

  async function change(request: IncomingMessage, id: string) {
    const model = named(id);
    if (request.method === "DELETE") return remove(model);
    if (request.method !== "PUT")
      throw new HttpError(405, "method_not_allowed", "Method is not allowed");
    if (!fits(model))
      throw new HttpError(
        409,
        "not_enough_memory",
        `This Mac has too little memory for ${model.name}`,
      );
    install(model);
  }

  return {
    known,
    get installed() {
      return known.filter((model) => fits(model) && installed.has(model.id));
    },
    async use(id: string) {
      const model = known.find((entry) => entry.id === id && installed.has(id));
      if (!model || !engine) throw new Error("This model is not installed on this Mac");
      return engine.use(
        id,
        folder(id),
        model.contextWindow,
        memory >= 2 * model.minimumMemoryGB * gigabyte,
      );
    },
    async handle(request: IncomingMessage, response: ServerResponse) {
      if (request.url !== root && !request.url?.startsWith(`${root}/`)) return false;
      response.setHeader("cache-control", "no-store");
      if (request.url === root) {
        if (request.method !== "GET")
          throw new HttpError(405, "method_not_allowed", "Method is not allowed");
        sendJson(response, 200, list());
        return true;
      }
      await change(request, request.url.slice(root.length + 1));
      sendEmpty(response, 204);
      return true;
    },
    async close() {
      const active = [
        ...installing.values(),
      ];
      for (const { controller } of active) controller.abort();
      await Promise.all(active.map(({ finished }) => finished));
      await engine?.stop();
    },
  };
}

export type LocalModels = Awaited<ReturnType<typeof openLocalModels>>;
