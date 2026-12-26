// Keeps a screen on each TV in cast.toml, until you press Ctrl+C.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isQuiet, readSettings, type Tv } from "./cast-settings";
import { askShowing, findChromecast } from "./chromecast";
import { closeOnChromecast, openOnChromecast } from "./dashcast";
import { openPage } from "./headless";
import { type Cast, createKeeper } from "./keep-casting";
import { createRelay } from "./relay";

const CHECK_MS = 10_000;
const APPEAR_MS = 15_000;
/** The top folder of the project, where settings are kept. */
const PROJECT = resolve(import.meta.dir, "../..");
const SETTINGS_FILE = process.env.CAST_FILE ?? join(PROJECT, "cast.toml");
const SERVER = `http://127.0.0.1:${process.env.PORT ?? 4321}`;
const FILES = join(PROJECT, ".cast");

const stopping = new AbortController();
const { signal } = stopping;
const relay = createRelay(SERVER, Number(process.env.CAST_PORT ?? 4399));

/** Waits for `done`, but not after Ctrl+C. */
async function appears(done: () => Promise<boolean> | boolean) {
  const giveUpAt = Date.now() + APPEAR_MS;
  while (!signal.aborted && Date.now() < giveUpAt) {
    if (await done()) return true;
    await Bun.sleep(500);
  }
  return false;
}

async function watch(tv: Tv) {
  const id = createHash("sha256").update(tv.name).digest("hex").slice(0, 12);
  // If this is killed, DashCast stays on the TV. This is how the next run knows
  // that it's ours to replace.
  const sessionFile = Bun.file(join(FILES, `${id}.session`));
  let leftover = (await sessionFile.exists()) ? await sessionFile.text() : null;

  let address: string | null = null;
  const ask = async () => {
    address ??= await findChromecast(tv.name);
    const showing = address ? await askShowing(address) : null;
    if (!showing) address = null; // It may have a new one, so look again.
    if (address && showing && !showing.idle && showing.session === leftover) {
      await closeOnChromecast(address, leftover);
      leftover = null;
      return askShowing(address);
    }
    return showing;
  };
  /** Starting takes a while, and someone may have used the TV since the last look. */
  const checkFree = async () => {
    if (signal.aborted || !(await ask())?.idle || !address) {
      throw new Error("the TV is no longer free.");
    }
    return address;
  };

  async function startDashCast(): Promise<Cast> {
    const chromecast = await checkFree();
    const { origin, pathname, search, hash } = new URL(tv.url);
    const isOurs = origin === SERVER;
    const session = await openOnChromecast(chromecast, (thisPc) =>
      isOurs
        ? `${relay.letIn(chromecast, thisPc)}${pathname}${search}${hash}`
        : tv.url,
    );
    const stop = async () => {
      await closeOnChromecast(chromecast, session);
      relay.shutOut(chromecast);
      await rm(sessionFile.name!, { force: true });
    };
    await Bun.write(sessionFile, session);
    if (isOurs && !(await appears(() => relay.hearsFrom(chromecast)))) {
      await stop();
      throw new Error(
        "the Chromecast can't reach this PC. See Firewall in README.md.",
      );
    }
    const isAlive = () => !isOurs || relay.hearsFrom(chromecast);
    return { session, isAlive, stop };
  }

  async function startChrome(): Promise<Cast> {
    // One Chrome each, so TVs can have different sizes and one can't break another.
    const page = await openPage(tv, join(FILES, id));
    // So that Ctrl+C doesn't have to wait for the cast to start first.
    signal.addEventListener("abort", page.close, { once: true });
    try {
      await checkFree();
      await page.cast();
      let session = "";
      await appears(async () => {
        const showing = await ask();
        if (showing && !showing.idle) ({ session } = showing);
        return session !== "" || !page.isAlive();
      });
      if (!session) throw new Error("nothing appeared on the TV.");
      return { session, isAlive: page.isAlive, stop: page.close };
    } catch (error) {
      await page.close();
      throw error;
    }
  }

  async function start() {
    // Or the TV would show an error page.
    const response = await fetch(tv.url).catch(() => null);
    if (!response?.ok) throw new Error(`${tv.url} isn't working.`);
    return tv.via === "chrome" ? startChrome() : startDashCast();
  }

  const keeper = createKeeper({
    ask,
    start,
    isQuiet: (now) => isQuiet(tv, new Date(now)),
    log: (text) =>
      console.log(`${new Date().toLocaleTimeString()}  ${tv.name}: ${text}`),
  });
  while (!signal.aborted) {
    try {
      await keeper.check(Date.now());
    } catch (error) {
      console.error(`${tv.name}:`, error);
    }
    for (let i = 0; i < CHECK_MS / 100 && !signal.aborted; i++) {
      await Bun.sleep(100);
    }
  }
  await keeper.stop();
}

let tvs: Tv[];
try {
  tvs = readSettings(await Bun.file(SETTINGS_FILE).text(), SERVER);
} catch (error) {
  console.error(`Can't use ${SETTINGS_FILE}: ${(error as Error).message}`);
  console.error("See cast.example.toml.");
  process.exit(1);
}

mkdirSync(FILES, { recursive: true });
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(name, () => {
    if (!signal.aborted) console.log("Stopping the casts.");
    stopping.abort();
  });
}
await Promise.all(tvs.map(watch));
await relay.stop();
process.exit(0);
