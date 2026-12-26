import { beforeEach, expect, test } from "bun:test";
import type { Showing } from "./chromecast";
import { createKeeper, IDLE_MS } from "./keep-casting";

const IDLE: Showing = { idle: true };
const VIDEO: Showing = { idle: false, app: "YouTube", session: "video" };

let showing: Showing | null;
let alive: boolean;
let works: boolean;
let quiet: boolean;
let starts: number;
let stops: number;
let logs: string[];
let now: number;
let keeper: ReturnType<typeof createKeeper>;

beforeEach(() => {
  showing = IDLE;
  alive = works = true;
  quiet = false;
  starts = stops = now = 0;
  logs = [];
  keeper = createKeeper({
    ask: async () => showing,
    start: async () => {
      starts++;
      if (!works) throw new Error("no");
      const session = `ours ${starts}`;
      showing = { idle: false, app: "Chrome Mirroring", session };
      alive = true;
      return {
        session,
        isAlive: () => alive,
        stop: async () => void stops++,
      };
    },
    isQuiet: () => quiet,
    log: (text) => logs.push(text),
  });
});

/** Checks every 10 seconds, as the real thing does. */
async function pass(ms: number) {
  for (const end = now + ms; now < end; now += 10_000) await keeper.check(now);
}

test("casts to an idle TV straight away, and only once", async () => {
  await pass(10 * IDLE_MS);
  expect(starts).toBe(1);
  expect(stops).toBe(0);
});

test("never interrupts something else, and waits a minute after it ends", async () => {
  showing = VIDEO;
  await pass(60 * IDLE_MS);
  expect(starts).toBe(0);
  showing = IDLE;
  await pass(IDLE_MS);
  expect(starts).toBe(0);
  await pass(10_000);
  expect(starts).toBe(1);
});

test("a short gap between videos doesn't count as idle", async () => {
  for (let i = 0; i < 5; i++) {
    showing = VIDEO;
    await pass(IDLE_MS);
    showing = IDLE;
    await pass(IDLE_MS / 2);
  }
  expect(starts).toBe(0);
});

test("gives way when something else is cast, then comes back", async () => {
  await pass(5 * IDLE_MS);
  showing = VIDEO;
  await pass(5 * IDLE_MS);
  expect([starts, stops]).toEqual([1, 1]);
  showing = IDLE;
  await pass(2 * IDLE_MS);
  expect(starts).toBe(2);
});

test("starts again after the Chromecast restarts", async () => {
  await pass(5 * IDLE_MS);
  showing = null;
  await pass(IDLE_MS);
  expect([starts, stops]).toEqual([1, 1]);
  showing = IDLE;
  await pass(2 * IDLE_MS);
  expect(starts).toBe(2);
});

test("a missed answer or two doesn't end the cast", async () => {
  await pass(IDLE_MS);
  const ours = showing;
  showing = null;
  await pass(20_000);
  showing = ours;
  await pass(IDLE_MS);
  expect([starts, stops]).toEqual([1, 0]);
});

test("starts a fresh Chrome if Chrome stops", async () => {
  await pass(5 * IDLE_MS);
  alive = false;
  await pass(10_000);
  expect(stops).toBe(1);
  showing = IDLE;
  await pass(2 * IDLE_MS);
  expect(starts).toBe(2);
});

test("tries less and less often when casting keeps failing", async () => {
  works = false;
  await pass(60 * IDLE_MS);
  expect(starts).toBeGreaterThan(4);
  expect(starts).toBeLessThan(10);
  expect(logs).toEqual(["Couldn't cast: no"]); // said once, not every time
});

test("doesn't start again in quiet hours, but does when they end", async () => {
  await pass(5 * IDLE_MS);
  quiet = true;
  await pass(5 * IDLE_MS);
  expect([starts, stops]).toEqual([1, 0]); // a running cast carries on
  showing = IDLE;
  await pass(60 * IDLE_MS);
  expect([starts, stops]).toEqual([1, 1]);
  quiet = false;
  await pass(10_000);
  expect(starts).toBe(2);
});

test("starts in quiet hours if someone has just run it", async () => {
  quiet = true;
  await pass(10_000);
  expect(starts).toBe(1);
});

test("starts in quiet hours once the Chromecast is found", async () => {
  quiet = true;
  showing = null;
  await pass(5 * IDLE_MS);
  expect(starts).toBe(0);
  showing = IDLE;
  await pass(10_000);
  expect(starts).toBe(1);
});

test("tries again in quiet hours if the first try fails", async () => {
  quiet = true;
  works = false;
  await pass(10_000);
  expect(starts).toBe(1);
  works = true;
  await pass(2 * IDLE_MS);
  expect(starts).toBe(2);
  expect(logs).toEqual(["Couldn't cast: no", "Casting."]);
});

test("waits for quiet hours to end if the TV was in use at first", async () => {
  quiet = true;
  showing = VIDEO;
  await pass(10_000);
  showing = IDLE;
  await pass(60 * IDLE_MS);
  expect(starts).toBe(0);
  quiet = false;
  await pass(10_000);
  expect(starts).toBe(1);
});

test("waits for quiet hours to end if the TV is used after a failed try", async () => {
  quiet = true;
  works = false;
  await pass(10_000);
  works = true;
  showing = VIDEO;
  await pass(10_000);
  showing = IDLE;
  await pass(60 * IDLE_MS);
  expect(starts).toBe(1);
});

test("obeys quiet hours after the first cast, even one that ends at once", async () => {
  quiet = true;
  await pass(10_000);
  showing = IDLE;
  await pass(60 * IDLE_MS);
  expect([starts, stops]).toEqual([1, 1]);
});

test("stops the cast when told to", async () => {
  await pass(IDLE_MS);
  await keeper.stop();
  expect(stops).toBe(1);
});
