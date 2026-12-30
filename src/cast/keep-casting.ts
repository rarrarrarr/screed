import type { Showing } from "./chromecast";

/** How long a TV must be left idle before it's cast to again. */
export const IDLE_MS = 60_000;
/** A cast that ends this soon has failed, so the next try waits longer. */
const SHORT_MS = 2 * 60_000;
const LONGEST_WAIT_MS = 16 * 60_000;
/** Wi-Fi drops the odd question, so one missing answer means nothing. */
const MISSES = 3;

export type Cast = {
  /** Tells this cast from someone else's on the same TV. */
  session: string;
  isAlive: () => boolean;
  /** Must leave the TV alone if something else is on it by now. */
  stop: () => Promise<void>;
};

/** How a TV is doing. `state` is for programs, and `text` is for people. */
export type Status = {
  /** `waiting` means that nothing is wrong, but something else comes first. */
  state: "starting" | "casting" | "waiting" | "failed";
  text: string;
};

/**
 * Decides when to cast to one TV: straight away if it's idle, and again whenever
 * it has been idle for a minute, except in quiet hours. Those don't count until the
 * first cast starts or something else is on the TV. It never takes over from
 * something else, except once at the start with `takeOver`.
 */
export function createKeeper(tv: {
  ask: () => Promise<Showing | null>;
  /** Must check that the TV is still idle, unless it's told to take over. */
  start: (takeOver: boolean) => Promise<Cast>;
  /** Someone has just asked for the TV, so the first cast replaces what's on it. */
  takeOver: boolean;
  isQuiet: (now: number) => boolean;
  log: (text: string) => void;
  /** Called often, even if nothing has changed. */
  report: (status: Status) => void;
}) {
  let cast: Cast | null = null;
  let startedAt = 0;
  let idleSince: number | null = null;
  let wait = 0; // The first cast doesn't wait.
  let misses = 0;
  // Someone has just run this, so they want a cast now, even in quiet hours. That
  // lasts until they get one, or the TV turns out to be in use.
  let asked = true;
  let { takeOver } = tv;
  let lastLog = "";
  let state: Status["state"] = "starting";

  /** Says each thing once, and not again until something else happens. */
  const log = (text: string) => {
    if (text !== lastLog) tv.log(text);
    lastLog = text;
  };
  const report = (newState: Status["state"], text: string) => {
    state = newState;
    tv.report({ state, text });
  };
  const say = (newState: Status["state"], text: string) => {
    log(text);
    report(newState, text);
  };

  async function end(now: number, newState: Status["state"], why: string) {
    say(newState, why);
    await cast?.stop();
    cast = null;
    idleSince = null;
    slowDown(now - startedAt < SHORT_MS);
  }
  const slowDown = (failed: boolean) => {
    wait = failed
      ? Math.min(Math.max(wait, IDLE_MS / 2) * 2, LONGEST_WAIT_MS)
      : IDLE_MS;
  };

  async function look(now: number) {
    const showing = await tv.ask();
    const wasLost = misses >= MISSES;
    misses = showing ? 0 : misses + 1;

    if (cast) {
      if (!cast.isAlive()) return end(now, "failed", "The page stopped.");
      if (!showing) {
        if (misses >= MISSES) {
          await end(now, "failed", "The Chromecast went away.");
        }
        return;
      }
      if (showing.idle) return end(now, "waiting", "The cast ended.");
      if (showing.session !== cast.session) {
        return end(now, "waiting", `${showing.app} took over.`);
      }
      report("casting", "Casting."); // An unexpected error may have come before this.
      return;
    }

    if (!showing) {
      idleSince = null;
      if (misses >= MISSES) {
        say("failed", "Can't find the Chromecast. Still looking.");
      }
      return;
    }
    // Used up by the first answer, even if the cast then fails. A later try could
    // interrupt a video that someone started since.
    const takingOver = takeOver;
    takeOver = false;
    if (!showing.idle && !takingOver) {
      asked = false;
      idleSince = null;
      wait = IDLE_MS;
      say("waiting", `Showing ${showing.app}. Waiting until it's idle.`);
      return;
    }
    idleSince ??= now;
    if (now - idleSince < wait) {
      // A failure lasts until the next try, or it would come and go.
      if (state !== "failed") {
        report("waiting", "Idle. Waiting a while before casting.");
      } else if (wasLost) {
        report("failed", "Found the Chromecast again. Waiting to try again.");
      }
      return;
    }
    if (!asked && tv.isQuiet(now)) {
      say("waiting", "Idle, but it's quiet hours. Waiting until they end.");
      return;
    }
    try {
      if (!showing.idle) log(`Taking over from ${showing.app}.`);
      report("starting", "Starting a cast.");
      cast = await tv.start(takingOver);
      asked = false;
      startedAt = now;
      say("casting", "Casting.");
    } catch (error) {
      say("failed", `Couldn't cast: ${(error as Error).message}`);
      idleSince = null;
      slowDown(true);
    }
  }

  return {
    /** Looks at the TV once, and starts or cleans up after a cast if needed. */
    async check(now: number) {
      try {
        await look(now);
      } catch (error) {
        report("failed", `Unexpected error: ${(error as Error).message}`);
        throw error;
      }
    },
    async stop() {
      await cast?.stop();
      cast = null;
    },
  };
}
