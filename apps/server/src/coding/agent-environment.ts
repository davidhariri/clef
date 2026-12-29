import type { Context } from "@earendil-works/chord";
import {
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  ExecutionError,
  type ExecutionErrorCode,
  err,
  FileError,
  type FileErrorCode,
  type FileInfo,
  ok,
  type Result,
  type ShellExecResult,
  type TextLineReader,
} from "@earendil-works/pi-durable/env";
import type { AgentProcess } from "./agent-process.ts";

type Files<T> = Promise<Result<T, FileError>>;

export class AgentEnvironment implements ExecutionEnv {
  readonly id: string;
  cwd: string;
  readonly #process: AgentProcess;

  constructor(agent: string, cwd: string, process: AgentProcess) {
    this.id = `agent:${agent}`;
    this.cwd = cwd;
    this.#process = process;
  }

  async #call<T>(method: string, args: unknown[], context: Context, object?: number): Files<T> {
    if (context.abortSignal?.aborted) return err(new FileError("aborted", "aborted"));

    const answer = await this.#process.call({
      method,
      args,
      object,
      signal: context.abortSignal,
    });
    if ("failure" in answer) {
      const { code, message, path } = answer.failure;
      return err(new FileError(code as FileErrorCode, message, path));
    }
    return ok((answer.opened ?? answer.value) as T);
  }

  async #open<T>(
    method: string,
    args: unknown[],
    context: Context,
    use: (
      call: <V>(method: string, args: unknown[], context: Context) => Files<V>,
      close: (context: Context) => Promise<void>,
    ) => T,
  ): Files<T> {
    const opened = await this.#call<number>(method, args, context);
    if (!opened.ok) return opened;

    const call = <V>(name: string, values: unknown[], next: Context) =>
      this.#call<V>(name, values, next, opened.value);
    return ok(
      use(call, async (next) => {
        await call("close", [], next);
      }),
    );
  }

  async exec(
    ...[command, options, context]: Parameters<ExecutionEnv["exec"]>
  ): ReturnType<ExecutionEnv["exec"]> {
    if (context.abortSignal?.aborted) return err(new ExecutionError("aborted", "aborted"));

    const { onOutput, ...rest } = options ?? {};
    const stop = new AbortController();
    let failure: ExecutionError | undefined;
    const answer = await this.#process.call({
      method: "exec",
      args: [
        command,
        rest,
      ],
      signal: context.abortSignal
        ? AbortSignal.any([
            context.abortSignal,
            stop.signal,
          ])
        : stop.signal,
      output(text, stream) {
        if (failure) return;
        try {
          onOutput?.(text, context, {
            stream,
          });
        } catch (error) {
          failure = new ExecutionError(
            "callback_error",
            error instanceof Error ? error.message : String(error),
          );
          stop.abort();
        }
      },
    });
    if (failure) return err(failure);
    if ("failure" in answer) {
      const { code, message, spillPath } = answer.failure;
      const error = new ExecutionError(code as ExecutionErrorCode, message);
      if (spillPath) error.spillPath = spillPath;
      return err(error);
    }
    return ok(answer.value as ShellExecResult);
  }

  absolutePath(path: string, context: Context) {
    return this.#call<string>(
      "absolutePath",
      [
        path,
      ],
      context,
    );
  }

  joinPath(parts: string[], context: Context) {
    return this.#call<string>(
      "joinPath",
      [
        parts,
      ],
      context,
    );
  }

  readTextFile(path: string, context: Context) {
    return this.#call<string>(
      "readTextFile",
      [
        path,
      ],
      context,
    );
  }

  readTextLines(...[path, options, context]: Parameters<ExecutionEnv["readTextLines"]>) {
    return this.#call<string[]>(
      "readTextLines",
      [
        path,
        options,
      ],
      context,
    );
  }

  readBinaryFile(path: string, context: Context) {
    return this.#call<Uint8Array>(
      "readBinaryFile",
      [
        path,
      ],
      context,
    );
  }

  openTextLineReader(path: string, context: Context) {
    return this.#open<TextLineReader>(
      "openTextLineReader",
      [
        path,
      ],
      context,
      (call, close) => ({
        readLine: (next) => call("readLine", [], next),
        close,
      }),
    );
  }

  openBinaryReader(...[path, options, context]: Parameters<ExecutionEnv["openBinaryReader"]>) {
    return this.#open<BinaryReader>(
      "openBinaryReader",
      [
        path,
        options,
      ],
      context,
      (call, close) => ({
        info: (next) => call("info", [], next),
        read: (offset, length, next) =>
          call(
            "read",
            [
              offset,
              length,
            ],
            next,
          ),
        scanLines: (range, next) =>
          call(
            "scanLines",
            [
              range,
            ],
            next,
          ),
        close,
      }),
    );
  }

  openDirReader(path: string, context: Context) {
    return this.#open<DirReader>(
      "openDirReader",
      [
        path,
      ],
      context,
      (call, close) => ({
        next: (maxEntries, next) =>
          call(
            "next",
            [
              maxEntries,
            ],
            next,
          ),
        close,
      }),
    );
  }

  writeFile(path: string, content: string | Uint8Array, context: Context) {
    return this.#call<void>(
      "writeFile",
      [
        path,
        content,
      ],
      context,
    );
  }

  appendFile(path: string, content: string | Uint8Array, context: Context) {
    return this.#call<void>(
      "appendFile",
      [
        path,
        content,
      ],
      context,
    );
  }

  truncateFile(path: string, size: number, context: Context) {
    return this.#call<void>(
      "truncateFile",
      [
        path,
        size,
      ],
      context,
    );
  }

  flushFile(path: string, context: Context) {
    return this.#call<void>(
      "flushFile",
      [
        path,
      ],
      context,
    );
  }

  renameFile(source: string, destination: string, context: Context) {
    return this.#call<void>(
      "renameFile",
      [
        source,
        destination,
      ],
      context,
    );
  }

  fileInfo(...[path, context]: Parameters<ExecutionEnv["fileInfo"]>) {
    return this.#call<FileInfo>(
      "fileInfo",
      [
        path,
      ],
      context,
    );
  }

  listDir(...[path, context]: Parameters<ExecutionEnv["listDir"]>) {
    return this.#call<FileInfo[]>(
      "listDir",
      [
        path,
      ],
      context,
    );
  }

  async watch(): Files<never> {
    return err(new FileError("not_supported", "Watching files is not supported"));
  }

  canonicalPath(path: string, context: Context) {
    return this.#call<string>(
      "canonicalPath",
      [
        path,
      ],
      context,
    );
  }

  exists(path: string, context: Context) {
    return this.#call<boolean>(
      "exists",
      [
        path,
      ],
      context,
    );
  }

  createDir(...[path, options, context]: Parameters<ExecutionEnv["createDir"]>) {
    return this.#call<void>(
      "createDir",
      [
        path,
        options,
      ],
      context,
    );
  }

  remove(...[path, options, context]: Parameters<ExecutionEnv["remove"]>) {
    return this.#call<void>(
      "remove",
      [
        path,
        options,
      ],
      context,
    );
  }

  createTempDir(prefix: string | undefined, context: Context) {
    return this.#call<string>(
      "createTempDir",
      [
        prefix,
      ],
      context,
    );
  }

  createTempFile(...[options, context]: Parameters<ExecutionEnv["createTempFile"]>) {
    return this.#call<string>(
      "createTempFile",
      [
        options,
      ],
      context,
    );
  }

  async cleanup() {}
}
