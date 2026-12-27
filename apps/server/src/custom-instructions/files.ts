import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HttpError } from "../http/index.ts";

export const maximumBytes = 8192;

function invalidFile() {
  return new HttpError(
    409,
    "invalid_instructions_file",
    "Cannot access custom instructions safely",
  );
}

function inspect(path: string) {
  return lstatSync(path, {
    throwIfNoEntry: false,
  });
}

function checkDirectory(path: string, create: boolean) {
  const stat = inspect(path);
  if (!stat && create) {
    mkdirSync(path, {
      mode: 0o700,
    });
  } else if (!stat?.isDirectory()) {
    throw invalidFile();
  }
}

function verifyFile(path: string, stat: Stats) {
  const current = inspect(path);
  if (current?.dev !== stat.dev || current.ino !== stat.ino || current.nlink !== 1) {
    throw invalidFile();
  }
}

function readInstructions(path: string, makePrivate = false) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maximumBytes) {
      throw invalidFile();
    }

    const bytes = Buffer.alloc(stat.size + 1);
    const bytesRead = readSync(file, bytes);
    if (bytesRead !== stat.size) {
      throw invalidFile();
    }

    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes.subarray(0, bytesRead));
    if (makePrivate) {
      fchmodSync(file, 0o600);
    }

    return {
      text,
      stat,
    };
  } finally {
    closeSync(file);
  }
}

export function instructionFiles(directory: string) {
  const agents = join(directory, "agents");

  function pathFor(id: number, create = false) {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw invalidFile();
    }

    const agent = join(agents, String(id));
    checkDirectory(agents, create);
    checkDirectory(agent, create);
    return join(agent, "AGENTS.md");
  }

  function prepare(id: number, mode: "existing" | "new") {
    const path = pathFor(id, true);
    const target = inspect(path);
    if (!target) {
      writeFileSync(path, "", {
        flag: "wx",
        mode: 0o600,
      });
    } else if (mode !== "existing") {
      if (!target.isFile() || target.size !== 0 || target.nlink !== 1) {
        throw invalidFile();
      }

      readInstructions(path, true);
    }
  }

  function read(id: number) {
    try {
      const path = pathFor(id);
      const target = inspect(path);
      if (!target) {
        return {
          text: "",
          revision: "missing",
        };
      }

      if (!target.isFile()) {
        throw invalidFile();
      }

      const { text, stat } = readInstructions(path);
      verifyFile(pathFor(id), stat);
      return {
        text,
        revision: `${stat.dev}:${stat.ino}:${stat.ctimeMs}:${stat.size}`,
      };
    } catch {
      throw invalidFile();
    }
  }

  async function append(id: number, line: string, signal?: AbortSignal) {
    const current = read(id);
    if (current.text.split(/\r?\n/).includes(line)) return false;

    const separator = current.text && !current.text.endsWith("\n") ? "\n" : "";
    await change(id, `${current.text}${separator}${line}`, current, signal);
    return true;
  }

  async function removeLine(id: number, line: string, signal?: AbortSignal) {
    const current = read(id);
    const lines = current.text.split("\n");
    const index = lines.findIndex((item) => item.trim() === line);
    if (index < 0) return false;

    await change(id, lines.toSpliced(index, 1).join("\n"), current, signal);
    return true;
  }

  async function change(
    id: number,
    text: string,
    current: ReturnType<typeof read>,
    signal?: AbortSignal,
  ) {
    if (Buffer.byteLength(text) > maximumBytes) throw invalidFile();
    await replace(id, text, current, signal);
  }

  async function set(id: number, text: string) {
    read(id);
    await replace(id, text);
  }

  async function replace(
    id: number,
    text: string,
    expected?: ReturnType<typeof read>,
    signal?: AbortSignal,
  ) {
    const temporary = join(dirname(pathFor(id)), `.AGENTS.md.${randomUUID()}`);
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }

      const latest = read(id);
      signal?.throwIfAborted();
      if (expected && (latest.revision !== expected.revision || latest.text !== expected.text)) {
        throw invalidFile();
      }

      renameSync(temporary, pathFor(id));
    } catch (error) {
      unlinkSync(temporary);
      throw error;
    }
  }

  return {
    prepare,
    read,
    set,
    append,
    removeLine,
  };
}

export type InstructionFiles = ReturnType<typeof instructionFiles>;
