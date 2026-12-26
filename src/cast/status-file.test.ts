import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { mkdirSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { log } from "../log";
import { createStatusFile } from "./status-file";

const CASTING = { state: "casting", text: "Casting." } as const;

let folder: string;
let path: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "screed-"));
  path = join(folder, "status.json");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

test("lists every TV from the start, in order", async () => {
  const file = createStatusFile(path, ["A", "B"]);
  const starting = { state: "starting", text: "Looking for the Chromecast." };
  expect(await Bun.file(path).json()).toEqual({
    tvs: [
      { name: "A", ...starting },
      { name: "B", ...starting },
    ],
  });
  file.set("A", CASTING);
  expect(await Bun.file(path).json()).toEqual({
    tvs: [
      { name: "A", ...CASTING },
      { name: "B", ...starting },
    ],
  });
  expect(await readdir(folder)).toEqual(["status.json"]);
});

test("writes only when something changes", async () => {
  const file = createStatusFile(path, ["A"]);
  file.set("A", CASTING);
  const { mtimeMs } = await stat(path);
  await Bun.sleep(50);
  file.set("A", { ...CASTING });
  file.save();
  expect((await stat(path)).mtimeMs).toBe(mtimeMs);
});

test("logs a failed write once, and catches up later", async () => {
  const error = spyOn(log, "error").mockImplementation(() => {});
  try {
    mkdirSync(path); // A folder is in the way.
    const file = createStatusFile(path, ["A"]);
    file.set("A", CASTING);
    file.save();
    expect(error).toHaveBeenCalledTimes(1);
    rmdirSync(path);
    file.save();
    expect((await Bun.file(path).json()).tvs).toEqual([
      { name: "A", ...CASTING },
    ]);
  } finally {
    error.mockRestore();
  }
});

test("stays gone once it's removed", async () => {
  const file = createStatusFile(path, ["A"]);
  file.remove();
  file.set("A", CASTING);
  file.save();
  expect(await readdir(folder)).toEqual([]);
});
