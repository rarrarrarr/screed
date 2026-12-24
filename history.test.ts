import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHistory } from "./history";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** On a 10-minute mark, so that "a minute later" is in the same 10 minutes. */
const now = 3_000_000 * 10 * MINUTE;

test("starts empty", () => {
  expect(openHistory(":memory:").last24Hours(now)).toEqual([]);
});

test("readings in the same minute are averaged, and each minute counts equally", () => {
  const history = openHistory(":memory:");
  history.save(now, 10, 50);
  history.save(now + 5_000, 20, 50);
  history.save(now + 10_000, 60, 80); // this minute: CPU 30, RAM 60
  history.save(now + MINUTE, 50, 70);
  expect(history.last24Hours(now + MINUTE)).toEqual([
    { time: now, cpu: 40, ram: 65 },
  ]);
});

test("time with no readings is left out, not filled in", () => {
  const history = openHistory(":memory:");
  history.save(now - 3 * HOUR, 10, 50);
  history.save(now, 20, 60);
  expect(history.last24Hours(now).map((sample) => sample.time)).toEqual([
    now - 3 * HOUR,
    now,
  ]);
});

test("only the last 24 hours are returned", () => {
  const history = openHistory(":memory:");
  history.save(now - DAY - MINUTE, 10, 50);
  history.save(now - DAY, 20, 60);
  expect(history.last24Hours(now)).toEqual([
    { time: now - DAY, cpu: 20, ram: 60 },
  ]);
});

test("readings are deleted after 7 days", () => {
  const history = openHistory(":memory:");
  const old = now - 7 * DAY - MINUTE;
  history.save(old, 10, 50);
  expect(history.last24Hours(old)).toHaveLength(1);
  history.save(now, 20, 60);
  expect(history.last24Hours(old).map((sample) => sample.time)).toEqual([now]);
});

test("a file is still there after closing, and two servers can share it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "screens-dashboard-"));
  const file = join(folder, "history.sqlite");
  try {
    const first = openHistory(file);
    first.save(now, 10, 50);
    const second = openHistory(file);
    second.save(now, 30, 70);
    first.close();
    second.close();

    const reopened = openHistory(file);
    expect(reopened.last24Hours(now)).toEqual([
      { time: now, cpu: 20, ram: 60 },
    ]);
    reopened.close();
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
});
