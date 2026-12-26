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
  history.save(now, 10, 50, null);
  history.save(now + 5_000, 20, 50, null);
  history.save(now + 10_000, 60, 80, null); // this minute: CPU 30, RAM 60
  history.save(now + MINUTE, 50, 70, null);
  expect(history.last24Hours(now + MINUTE)).toEqual([
    { time: now, cpu: 40, ram: 65, down: null, up: null },
  ]);
});

test("time with no readings is left out, not filled in", () => {
  const history = openHistory(":memory:");
  history.save(now - 3 * HOUR, 10, 50, null);
  history.save(now, 20, 60, null);
  expect(history.last24Hours(now).map((sample) => sample.time)).toEqual([
    now - 3 * HOUR,
    now,
  ]);
});

test("only the last 24 hours are returned", () => {
  const history = openHistory(":memory:");
  history.save(now - DAY - MINUTE, 10, 50, null);
  history.save(now - DAY, 20, 60, null);
  expect(history.last24Hours(now)).toEqual([
    { time: now - DAY, cpu: 20, ram: 60, down: null, up: null },
  ]);
});

test("readings are deleted after 7 days", () => {
  const history = openHistory(":memory:");
  const old = now - 7 * DAY - MINUTE;
  history.save(old, 10, 50, null);
  expect(history.last24Hours(old)).toHaveLength(1);
  history.save(now, 20, 60, null);
  expect(history.last24Hours(old).map((sample) => sample.time)).toEqual([now]);
});

test("the network is averaged the same way, over the minutes that have it", () => {
  const history = openHistory(":memory:");
  history.save(now, 10, 50, { downMbps: 1, upMbps: 0.1 });
  history.save(now + 5_000, 10, 50, { downMbps: 3, upMbps: 0.3 });
  history.save(now + MINUTE, 10, 50, { downMbps: 8, upMbps: 0.4 });
  history.save(now + 2 * MINUTE, 10, 50, null);
  expect(history.last24Hours(now + 2 * MINUTE)).toEqual([
    { time: now, cpu: 10, ram: 50, down: 5, up: 0.3 },
  ]);
});

test("a file is still there after closing, and two servers can share it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "screed-"));
  const file = join(folder, "history.sqlite");
  try {
    const first = openHistory(file);
    first.save(now, 10, 50, null);
    const second = openHistory(file);
    second.save(now, 30, 70, null);
    first.close();
    second.close();

    const reopened = openHistory(file);
    expect(reopened.last24Hours(now)).toEqual([
      { time: now, cpu: 20, ram: 60, down: null, up: null },
    ]);
    reopened.close();
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
});
