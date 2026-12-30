import { beforeEach, expect, test } from "bun:test";
import type { Showing } from "./chromecast";
import { createKeeper, IDLE_MS, type Status } from "./keep-casting";

const IDLE: Showing = { idle: true };
const VIDEO: Showing = { idle: false, app: "YouTube", session: "video" };

let showing: Showing | null;
let alive: boolean;
let works: boolean;
let quiet: boolean;
let broken: boolean;
let starts: number;
/** Whether each start was told to take over. */
let takeOvers: boolean[];
let stops: number;
let logs: string[];
/** What it reported, without repeats. */
let statuses: Status[];
let lastStatus: Status | null;
let now: number;
let keeper: ReturnType<typeof createKeeper>;

beforeEach(() => {
  showing = IDLE;
  alive = works = true;
  quiet = broken = false;
  starts = stops = now = 0;
  takeOvers = [];
  logs = [];
  statuses = [];
  lastStatus = null;
  keeper = create(false);
});

const create = (takeOver: boolean) =>
  createKeeper({
    takeOver,
    ask: async () => {
      if (broken) throw new Error("oops");
      return showing;
    },
    start: async (takeOver) => {
      starts++;
      takeOvers.push(takeOver);
      if (!works) throw new Error("no");
      const session = `ours ${starts}`;
      showing = { idle: false, app: "DashCast", session };
      alive = true;
      return {
        session,
        isAlive: () => alive,
        stop: async () => void stops++,
      };
    },
    isQuiet: () => quiet,
    log: (text) => logs.push(text),
    report: (status) => {
      if (!Bun.deepEquals(status, lastStatus)) statuses.push(status);
      lastStatus = status;
    },
  });

/** The states it has gone through since the last call, without repeats. */
function states() {
  const all = statuses.splice(0).map(({ state }) => state);
  return all.filter((state, i) => state !== all[i - 1]);
}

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

test("takes over from something else when asked to", async () => {
  keeper = create(true);
  showing = VIDEO;
  await pass(10_000);
  expect(takeOvers).toEqual([true]);
  expect(logs).toEqual(["Taking over from YouTube.", "Casting."]);
  expect(states()).toEqual(["starting", "casting"]);
});

test("takes over in quiet hours too", async () => {
  keeper = create(true);
  quiet = true;
  showing = VIDEO;
  await pass(10_000);
  expect(takeOvers).toEqual([true]);
});

test("takes over once the Chromecast is found", async () => {
  keeper = create(true);
  showing = null;
  await pass(5 * IDLE_MS);
  expect(starts).toBe(0);
  showing = VIDEO;
  await pass(10_000);
  expect(takeOvers).toEqual([true]);
});

test("gives way after taking over, and waits until it's idle for a minute", async () => {
  keeper = create(true);
  showing = VIDEO;
  await pass(5 * IDLE_MS);
  showing = { ...VIDEO, session: "another video" };
  await pass(60 * IDLE_MS);
  expect([starts, stops]).toEqual([1, 1]);
  showing = IDLE;
  await pass(IDLE_MS);
  expect(starts).toBe(1);
  await pass(10_000);
  expect(takeOvers).toEqual([true, false]);
});

test("doesn't take over again if that cast fails", async () => {
  keeper = create(true);
  works = false;
  showing = VIDEO;
  await pass(10_000);
  expect(states()).toEqual(["starting", "failed"]);
  works = true;
  await pass(60 * IDLE_MS);
  expect(takeOvers).toEqual([true]);
  expect(states()).toEqual(["waiting"]);
  showing = IDLE;
  await pass(2 * IDLE_MS);
  expect(takeOvers).toEqual([true, false]);
});

test("an idle TV uses up taking over, even if that cast fails", async () => {
  keeper = create(true);
  works = false;
  await pass(10_000);
  works = true;
  showing = VIDEO;
  await pass(60 * IDLE_MS);
  expect(takeOvers).toEqual([true]);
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

test("starts a new cast if the page stops", async () => {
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

test("reports a cast that starts and carries on", async () => {
  await pass(5 * IDLE_MS);
  expect(statuses).toEqual([
    { state: "starting", text: "Starting a cast." },
    { state: "casting", text: "Casting." },
  ]);
});

test("reports waiting while something else is on, and for a minute after", async () => {
  showing = VIDEO;
  await pass(IDLE_MS);
  expect(statuses).toEqual([
    { state: "waiting", text: "Showing YouTube. Waiting until it's idle." },
  ]);
  showing = IDLE;
  await pass(10_000);
  expect(statuses.at(-1)).toEqual({
    state: "waiting",
    text: "Idle. Waiting a while before casting.",
  });
  await pass(IDLE_MS);
  expect(states()).toEqual(["waiting", "starting", "casting"]);
});

test("reports waiting when a cast is replaced or ended", async () => {
  await pass(5 * IDLE_MS);
  states();
  showing = VIDEO;
  await pass(10_000);
  expect(statuses).toEqual([{ state: "waiting", text: "YouTube took over." }]);
  showing = IDLE;
  await pass(5 * IDLE_MS);
  expect(states()).toEqual(["waiting", "starting", "casting"]);
  showing = IDLE;
  await pass(10_000);
  expect(statuses).toEqual([{ state: "waiting", text: "The cast ended." }]);
});

test("reports waiting in quiet hours", async () => {
  await pass(5 * IDLE_MS);
  quiet = true;
  showing = IDLE;
  await pass(5 * IDLE_MS);
  expect(states()).toEqual(["starting", "casting", "waiting"]);
});

test("stays failed between tries", async () => {
  works = false;
  await pass(10_000);
  expect(states()).toEqual(["starting", "failed"]);
  await pass(IDLE_MS);
  expect(states()).toEqual([]);
  await pass(60 * IDLE_MS);
  // Only a try changes it, and that fails too.
  const later = states();
  expect(later.length).toBe(2 * (starts - 1));
  expect(new Set(later)).toEqual(new Set(["starting", "failed"]));
  expect(later.at(-1)).toBe("failed");
});

test("a failure gives way to something else on the TV", async () => {
  works = false;
  await pass(10_000);
  states();
  showing = VIDEO;
  await pass(10_000);
  expect(states()).toEqual(["waiting"]);
});

test("a failure gives way to quiet hours, once they're what it's waiting for", async () => {
  await pass(5 * IDLE_MS);
  alive = false;
  await pass(10_000);
  expect(states()).toEqual(["starting", "casting", "failed"]);
  quiet = true;
  showing = IDLE;
  await pass(IDLE_MS / 2);
  expect(states()).toEqual([]);
  await pass(IDLE_MS);
  expect(states()).toEqual(["waiting"]);
});

test("reports a Chromecast that it can't find, and then finds", async () => {
  showing = null;
  await pass(20_000);
  expect(states()).toEqual([]);
  await pass(IDLE_MS);
  expect(states()).toEqual(["failed"]);
  showing = IDLE;
  await pass(10_000);
  expect(states()).toEqual(["starting", "casting"]);
});

test("a lost Chromecast that's back stays failed, but isn't called lost", async () => {
  await pass(5 * IDLE_MS);
  showing = null;
  await pass(IDLE_MS);
  expect(states()).toEqual(["starting", "casting", "failed"]);
  showing = IDLE;
  await pass(20_000);
  expect(statuses).toEqual([
    {
      state: "failed",
      text: "Found the Chromecast again. Waiting to try again.",
    },
  ]);
  await pass(IDLE_MS);
  expect(states()).toEqual(["failed", "starting", "casting"]);
});

test("a missed answer or two doesn't change what it reports", async () => {
  await pass(IDLE_MS);
  states();
  const ours = showing;
  showing = null;
  await pass(20_000);
  showing = ours;
  await pass(IDLE_MS);
  expect(states()).toEqual([]);

  showing = VIDEO;
  await pass(20_000);
  states();
  showing = null;
  await pass(20_000);
  showing = VIDEO;
  await pass(10_000);
  expect(states()).toEqual([]);
});

test("reports an unexpected error, until a check works again", async () => {
  await pass(IDLE_MS);
  states();
  broken = true;
  await expect(keeper.check(now)).rejects.toThrow("oops");
  expect(statuses).toEqual([
    { state: "failed", text: "Unexpected error: oops" },
  ]);
  broken = false;
  await pass(10_000);
  expect(states()).toEqual(["failed", "casting"]);
  expect([starts, stops]).toEqual([1, 0]);
});
