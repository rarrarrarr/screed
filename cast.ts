// Keeps a screen on each TV in cast.toml, until you press Ctrl+C.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isQuiet, readSettings, type Tv } from "./cast-settings";
import { askShowing, findChromecast } from "./chromecast";
import { openPage } from "./headless";
import { type Cast, createKeeper } from "./keep-casting";

const CHECK_MS = 10_000;
const APPEAR_MS = 15_000;
const SETTINGS_FILE =
  process.env.CAST_FILE ?? join(import.meta.dir, "cast.toml");
const SERVER = `http://127.0.0.1:${process.env.PORT ?? 4321}`;

const stopping = new AbortController();
const { signal } = stopping;

function watch(tv: Tv) {
  let address: string | null = null;
  const ask = async () => {
    address ??= await findChromecast(tv.name);
    const showing = address ? await askShowing(address) : null;
    if (!showing) address = null; // It may have a new one, so look again.
    return showing;
  };

  async function start(): Promise<Cast> {
    // Or the TV would show Chrome's error page.
    const response = await fetch(tv.url).catch(() => null);
    if (!response?.ok) throw new Error(`${tv.url} isn't working.`);

    // One Chrome each, so TVs can have different sizes and one can't break another.
    const id = createHash("sha256").update(tv.name).digest("hex").slice(0, 12);
    const page = await openPage(tv, join(import.meta.dir, ".cast", id));
    // So that Ctrl+C doesn't have to wait for the cast to start first.
    signal.addEventListener("abort", page.close, { once: true });
    try {
      // Starting Chrome takes a few seconds, and someone may have used the TV since.
      if (signal.aborted || !(await ask())?.idle) {
        throw new Error("the TV is no longer free.");
      }
      await page.cast();
      const giveUpAt = Date.now() + APPEAR_MS;
      while (page.isAlive() && Date.now() < giveUpAt) {
        const showing = await ask();
        if (showing && !showing.idle) {
          const { isAlive, close } = page;
          return { session: showing.session, isAlive, stop: close };
        }
        await Bun.sleep(500);
      }
      throw new Error("nothing appeared on the TV.");
    } catch (error) {
      await page.close();
      throw error;
    }
  }

  const log = (text: string) =>
    console.log(`${new Date().toLocaleTimeString()}  ${tv.name}: ${text}`);
  const keeper = createKeeper({
    ask,
    start,
    isQuiet: (now) => isQuiet(tv, new Date(now)),
    log,
  });
  const running = (async () => {
    while (!signal.aborted) {
      try {
        await keeper.check(Date.now());
      } catch (error) {
        console.error(`${tv.name}:`, error);
      }
      for (let i = 0; i < CHECK_MS / 100 && !signal.aborted; i++)
        await Bun.sleep(100);
    }
    await keeper.stop();
  })();
  return running;
}

let tvs: Tv[];
try {
  tvs = readSettings(await Bun.file(SETTINGS_FILE).text(), SERVER);
} catch (error) {
  console.error(`Can't use ${SETTINGS_FILE}: ${(error as Error).message}`);
  console.error("See cast.example.toml.");
  process.exit(1);
}

for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(name, () => {
    if (!signal.aborted) console.log("Stopping the casts.");
    stopping.abort();
  });
}
await Promise.all(tvs.map(watch));
process.exit(0);
