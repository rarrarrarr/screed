// Writes messages to the terminal, and to a file for each day once startLog() is called.
import { appendFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const DAY = 24 * 60 * 60_000;
const KEEP_DAYS = 7;
const FOLDER = process.env.LOG_FOLDER ?? resolve(import.meta.dir, "..", "logs");

type Level = "info" | "warn" | "error";

/**
 * An error's stack, or its message if it has none. Never its other fields: when a
 * fetch fails, one of them is the whole address, and the weather's has the location.
 */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const text = error.stack || String(error);
  return error.cause === undefined
    ? text
    : `${text}\nCaused by: ${describe(error.cause)}`;
}

/** Such as "2026-01-31 18:05:09", in this PC's time zone. Swedish writes it that way. */
const localTime = (time: number) => new Date(time).toLocaleString("sv");
const localDay = (time: number) => localTime(time).slice(0, 10);

/** The parameters are for tests. */
export function createLog(
  terminal: Pick<Console, Level> = console,
  now = Date.now,
) {
  let files: { folder: string; name: string } | null = null;
  let prunedOn = "";
  let failing = false;

  function prune(folder: string, name: string) {
    const oldest = localDay(now() - KEEP_DAYS * DAY);
    for (const file of readdirSync(folder)) {
      const day = file.match(/^(.+)-(\d{4}-\d\d-\d\d)\.log$/);
      if (day?.[1] === name && day[2]! < oldest) rmSync(join(folder, file));
    }
  }

  function save(line: string) {
    if (!files) return;
    const { folder, name } = files;
    const today = localDay(now());
    try {
      mkdirSync(folder, { recursive: true });
      // Not left for later, so that the last lines before a crash are there too.
      appendFileSync(join(folder, `${name}-${today}.log`), `${line}\n`);
      failing = false;
      if (prunedOn === today) return;
      prunedOn = today;
      prune(folder, name);
    } catch (error) {
      // Trouble with the files mustn't stop anything else, or fill the terminal.
      if (!failing) terminal.error("Trouble with the log files:", error);
      failing = true;
    }
  }

  const toLine = (level: Level, text: string) =>
    `${localTime(now())} ${level.toUpperCase().padEnd(5)} ${text}`;

  function write(level: Level, text: string) {
    const line = toLine(level, text);
    terminal[level](line);
    save(line);
  }

  return {
    info: (message: string) => write("info", message),
    warn: (message: string) => write("warn", message),
    error: (message: string, error?: unknown) =>
      write(
        "error",
        error === undefined ? message : `${message} ${describe(error)}`,
      ),
    /** Only for the file, because Bun shows crashes in the terminal itself. */
    crashed: (error: unknown) =>
      save(toLine("error", `Crashed: ${describe(error)}`)),
    /** From now on, also writes to `<name>-<date>.log` in this folder. */
    toFiles(folder: string, name: string) {
      files = { folder, name };
    },
  };
}

export const log = createLog();

/** Call this first in each program. An empty LOG_FOLDER means no files. */
export function startLog(name: string) {
  if (FOLDER) log.toFiles(FOLDER, name);
  // Only looks on, so Bun still shows the crash in the terminal and exits, or with
  // --watch, waits for the next edit.
  process.on("uncaughtExceptionMonitor", (error) => log.crashed(error));
  // Without this, Bun wouldn't tell the one above about some failed promises.
  process.on("unhandledRejection", (error) => {
    throw error;
  });
}
