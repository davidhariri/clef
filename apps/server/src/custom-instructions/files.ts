import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fchownSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  type Stats,
  unlinkSync,
  writeSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HttpError } from "../http/index.ts";

export const maximumBytes = 8192;
const maximumFileBytes = 1024 * 1024;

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

function matchOwner(file: number, path: string) {
  const { uid, gid } = lstatSync(dirname(path));
  if (process.getuid?.() === 0) fchownSync(file, uid, gid);
}

function createFile(path: string) {
  const file = openSync(path, "wx", 0o600);
  try {
    matchOwner(file, path);
  } finally {
    closeSync(file);
  }
}

function verifyFile(path: string, stat: Stats) {
  const current = inspect(path);
  if (current?.dev !== stat.dev || current.ino !== stat.ino || current.nlink !== 1) {
    throw invalidFile();
  }
}

function readInstructions(path: string, limit: number, makePrivate = false) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) {
      throw invalidFile();
    }

    const complete = stat.size <= limit;
    const bytes = Buffer.alloc(complete ? stat.size + 1 : limit);
    const bytesRead = readSync(file, bytes);
    if (bytesRead !== (complete ? stat.size : limit)) {
      throw invalidFile();
    }

    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes.subarray(0, bytesRead), {
      stream: !complete,
    });
    if (makePrivate) {
      fchmodSync(file, 0o600);
    }

    return {
      text,
      complete,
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
      createFile(path);
    } else if (mode !== "existing") {
      if (!target.isFile() || target.size !== 0 || target.nlink !== 1) {
        throw invalidFile();
      }

      readInstructions(path, maximumBytes, true);
    }
  }

  function load(id: number, limit: number) {
    try {
      const path = pathFor(id);
      const target = inspect(path);
      if (!target) {
        return {
          text: "",
          complete: true,
        };
      }

      if (!target.isFile()) {
        throw invalidFile();
      }

      const { text, complete, stat } = readInstructions(path, limit);
      verifyFile(pathFor(id), stat);
      return {
        text,
        complete,
      };
    } catch {
      throw invalidFile();
    }
  }

  function read(id: number) {
    const { text, complete } = load(id, maximumFileBytes);
    if (!complete) throw invalidFile();
    return text;
  }

  function readForAgent(id: number) {
    const start = load(id, maximumBytes);
    const { text, complete } = start;
    if (!complete || !text || text.endsWith("\n") || Buffer.byteLength(text) >= maximumBytes)
      return start;

    const file = openSync(
      pathFor(id),
      constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      writeSync(file, "\n");
    } finally {
      closeSync(file);
    }
    return {
      text: `${text}\n`,
      complete,
    };
  }

  async function set(id: number, text: string) {
    read(id);
    const temporary = join(dirname(pathFor(id)), `.AGENTS.md.${randomUUID()}`);
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(text);
        matchOwner(file.fd, temporary);
        await file.sync();
      } finally {
        await file.close();
      }

      read(id);
      renameSync(temporary, pathFor(id));
    } catch (error) {
      unlinkSync(temporary);
      throw error;
    }
  }

  return {
    prepare,
    read,
    readForAgent,
    set,
  };
}

export type InstructionFiles = ReturnType<typeof instructionFiles>;
