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

/**
 * Decides when to cast to one TV: straight away if it's idle, and again whenever
 * it has been idle for a minute, except in quiet hours. Those don't count until the
 * first cast starts or something else is on the TV. It never takes over from
 * something else.
 */
export function createKeeper(tv: {
  ask: () => Promise<Showing | null>;
  start: () => Promise<Cast>;
  isQuiet: (now: number) => boolean;
  log: (text: string) => void;
}) {
  let cast: Cast | null = null;
  let startedAt = 0;
  let idleSince: number | null = null;
  let wait = 0; // The first cast doesn't wait.
  let misses = 0;
  // Someone has just run this, so they want a cast now, even in quiet hours. That
  // lasts until they get one, or the TV turns out to be in use.
  let asked = true;
  let lastLog = "";

  /** Says each thing once, and not again until something else happens. */
  const log = (text: string) => {
    if (text !== lastLog) tv.log(text);
    lastLog = text;
  };

  async function end(now: number, why: string) {
    log(why);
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

  return {
    /** Looks at the TV once, and starts or cleans up after a cast if needed. */
    async check(now: number) {
      const showing = await tv.ask();
      misses = showing ? 0 : misses + 1;

      if (cast) {
        if (!cast.isAlive()) return end(now, "The page stopped.");
        if (!showing) {
          if (misses >= MISSES) await end(now, "The Chromecast went away.");
          return;
        }
        if (showing.idle) return end(now, "The cast ended.");
        if (showing.session !== cast.session) {
          return end(now, `${showing.app} took over.`);
        }
        return;
      }

      if (!showing) {
        idleSince = null;
        if (misses >= MISSES) log("Can't find the Chromecast. Still looking.");
        return;
      }
      if (!showing.idle) {
        asked = false;
        idleSince = null;
        wait = IDLE_MS;
        log(`Showing ${showing.app}. Waiting until it's idle.`);
        return;
      }
      idleSince ??= now;
      if (now - idleSince < wait) return;
      if (!asked && tv.isQuiet(now)) {
        log("Idle, but it's quiet hours. Waiting until they end.");
        return;
      }
      try {
        cast = await tv.start();
        asked = false;
        startedAt = now;
        log("Casting.");
      } catch (error) {
        log(`Couldn't cast: ${(error as Error).message}`);
        idleSince = null;
        slowDown(true);
      }
    },
    async stop() {
      await cast?.stop();
      cast = null;
    },
  };
}
