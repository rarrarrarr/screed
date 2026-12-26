import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLog } from "./log";

const DAY = 24 * 60 * 60_000;
/** Noon on this PC, whatever its time zone. */
const noon = new Date(2026, 0, 31, 12, 5, 9).getTime();

let folder: string;
let now: number;
let shown: unknown[][];

const show = (...args: unknown[]) => void shown.push(args);
const create = () =>
  createLog({ info: show, warn: show, error: show }, () => now);
const read = (file: string) => Bun.file(join(folder, file)).text();

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "screed-"));
  now = noon;
  shown = [];
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));

test("the terminal and the file get the same lines, with the date and time", async () => {
  const log = create();
  log.toFiles(folder, "server");
  log.info("Started");
  log.warn("No weather");
  const lines = [
    "2026-01-31 12:05:09 INFO  Started",
    "2026-01-31 12:05:09 WARN  No weather",
  ];
  expect(shown).toEqual(lines.map((line) => [line]));
  expect(await read("server-2026-01-31.log")).toBe(`${lines.join("\n")}\n`);
});

test("writes no files unless asked to", async () => {
  create().info("Started");
  expect(shown).toHaveLength(1);
  expect(await readdir(folder)).toEqual([]);
});

test("each day has its own file", async () => {
  const log = create();
  log.toFiles(folder, "server");
  log.info("one");
  now += DAY;
  log.info("two");
  expect(await read("server-2026-01-31.log")).toEndWith("one\n");
  expect(await read("server-2026-02-01.log")).toEndWith("two\n");
});

test("deletes only its own files, after 7 days", async () => {
  const others = ["cast-2026-01-01.log", "server-notes.log", "server.txt"];
  for (const file of [
    ...others,
    "server-2026-01-23.log",
    "server-2026-01-24.log",
  ]) {
    await Bun.write(join(folder, file), "");
  }
  const log = create();
  log.toFiles(folder, "server");
  log.info("Started");
  expect((await readdir(folder)).sort()).toEqual(
    [...others, "server-2026-01-24.log", "server-2026-01-31.log"].sort(),
  );

  now += DAY; // It also does it while running.
  log.info("Still going");
  expect(await readdir(folder)).not.toContain("server-2026-01-24.log");
});

test("errors come with their stack and cause", () => {
  const cause = new Error("the reason");
  create().error("Refresh failed:", new Error("no luck", { cause }));
  const [line] = shown[0]!;
  expect(line).toStartWith(
    "2026-01-31 12:05:09 ERROR Refresh failed: Error: no luck",
  );
  expect(line).toContain("log.test.ts");
  expect(line).toContain("Caused by: Error: the reason");
});

test("a failed fetch doesn't give away its address", async () => {
  const stopped = Bun.serve({ port: 0, fetch: () => new Response() });
  const address = `http://127.0.0.1:${stopped.port}/?latitude=12.34`;
  await stopped.stop(true);
  const error = await fetch(address).catch((error: unknown) => error);
  // If this stops being true, Bun has changed and log.ts may not need to care.
  expect(Bun.inspect(error)).toContain("12.34");

  create().error("Refresh failed:", error);
  expect(shown[0]![0]).toContain("Unable to connect");
  expect(shown[0]![0]).not.toContain("12.34");
});

test("trouble with the files is reported once, and stops nothing", async () => {
  const file = join(folder, "not-a-folder");
  await Bun.write(file, "");
  const log = create();
  log.toFiles(file, "server");
  log.info("one");
  log.info("two");
  expect(shown.map(([first]) => first)).toEqual([
    "2026-01-31 12:05:09 INFO  one",
    "Trouble with the log files:",
    "2026-01-31 12:05:09 INFO  two",
  ]);
});

test.each([
  ["an error", `setTimeout(() => { throw new Error("oops"); })`],
  [
    "a failed promise",
    `Promise.reject(new Error("oops")); setInterval(() => {}, 1000)`,
  ],
  ["an error on startup", `await Promise.reject(new Error("oops"))`],
])("a crash from %s is in the file", async (_, code) => {
  const script = `import { startLog } from ${JSON.stringify(join(import.meta.dir, "log.ts"))};
    startLog("test"); ${code};`;
  const file = join(folder, "crash.ts");
  await Bun.write(file, script);
  const logs = join(folder, "logs");
  const program = Bun.spawn([process.execPath, file], {
    env: { ...process.env, LOG_FOLDER: logs },
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await program.exited).toBe(1);
  const [name = ""] = await readdir(logs);
  expect(await Bun.file(join(logs, name)).text()).toContain(
    "ERROR Crashed: Error: oops",
  );
});
