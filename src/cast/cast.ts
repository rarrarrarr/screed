// Keeps a screen on each TV in cast.toml, until you press Ctrl+C. With
// --stop-with-stdin, closing its standard input stops it too. With --take-over, the
// first cast to each TV replaces whatever is on it.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isQuiet, readSettings, type Tv } from "./cast-settings";
import { askShowing, findChromecast } from "./chromecast";
import { closeOnChromecast, openOnChromecast } from "./dashcast";
import { type Cast, createKeeper } from "./keep-casting";
import { log, startLog } from "../log";
import { isHostName, pageAddresses } from "./page-address";
import { createRelay } from "./relay";
import { createStatusFile } from "./status-file";

startLog("cast");

const CHECK_MS = 10_000;
const APPEAR_MS = 15_000;
/** The top folder of the project, where settings are kept. */
const PROJECT = resolve(import.meta.dir, "../..");
const SETTINGS_FILE = process.env.CAST_FILE ?? join(PROJECT, "cast.toml");
const SERVER = `http://127.0.0.1:${process.env.PORT ?? 4321}`;
/** A name for this PC that Chromecasts can look up. Empty means to use its number. */
const HOST = process.env.CAST_HOST;
const FILES = resolve(process.env.CAST_FOLDER ?? join(PROJECT, ".cast"));

const stopping = new AbortController();
const { signal } = stopping;
const relay = createRelay(SERVER, Number(process.env.CAST_PORT ?? 4399));

/** Waits for `done`, but not after being told to stop. */
async function appears(done: () => boolean) {
  const giveUpAt = Date.now() + APPEAR_MS;
  while (!signal.aborted && Date.now() < giveUpAt) {
    if (done()) return true;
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
  const checkFree = async (takeOver: boolean) => {
    const isFree = !signal.aborted && (takeOver || (await ask())?.idle);
    // Checked last, so that being told to stop doesn't cost someone their video.
    if (signal.aborted) throw new Error("it was told to stop.");
    if (!isFree || !address) throw new Error("the TV is no longer free.");
    return address;
  };

  async function start(takeOver: boolean): Promise<Cast> {
    // Or the TV would show an error page.
    const response = await fetch(tv.url).catch(() => null);
    if (!response?.ok) throw new Error(`${tv.url} isn't working.`);

    const chromecast = await checkFree(takeOver);
    const { origin, pathname, search, hash } = new URL(tv.url);
    if (origin !== SERVER) return open(chromecast, () => tv.url, false);

    let addresses: string[] = [];
    const first = await open(
      chromecast,
      (thisPc) => {
        const page = `${relay.letIn(chromecast, thisPc)}${pathname}${search}${hash}`;
        addresses = pageAddresses(page, HOST);
        return addresses[0]!;
      },
      true,
    );
    if (await appears(() => relay.hearsFrom(chromecast))) return first;
    await first.stop();

    const byNumber = addresses[1];
    if (byNumber && !signal.aborted) {
      log.warn(
        `${tv.name}: The page didn't open by name, so trying this PC's number. Some videos won't play that way.`,
      );
      // Not with `takeOver`: someone may have started a video since the first try.
      const again = await checkFree(false);
      const second = await open(
        again,
        (thisPc) => {
          relay.letIn(again, thisPc);
          return byNumber;
        },
        true,
      );
      if (await appears(() => relay.hearsFrom(again))) return second;
      await second.stop();
    }
    throw new Error(
      signal.aborted
        ? "it was told to stop."
        : "the Chromecast can't reach this PC. See Firewall in README.md.",
    );
  }

  async function open(
    chromecast: string,
    getUrl: (thisPc: string) => string,
    isOurs: boolean,
  ): Promise<Cast> {
    const session = await openOnChromecast(chromecast, getUrl);
    const stop = async () => {
      await closeOnChromecast(chromecast, session);
      relay.shutOut(chromecast);
      await rm(sessionFile.name!, { force: true });
    };
    await Bun.write(sessionFile, session);
    const isAlive = () => !isOurs || relay.hearsFrom(chromecast);
    return { session, isAlive, stop };
  }

  const keeper = createKeeper({
    ask,
    start,
    takeOver: process.argv.includes("--take-over"),
    isQuiet: (now) => isQuiet(tv, new Date(now)),
    log: (text) => log.info(`${tv.name}: ${text}`),
    report: (status) => statusFile.set(tv.name, status),
  });
  while (!signal.aborted) {
    try {
      await keeper.check(Date.now());
    } catch (error) {
      log.error(`${tv.name}:`, error);
    }
    statusFile.save(); // in case it couldn't be written before
    for (let i = 0; i < CHECK_MS / 100 && !signal.aborted; i++) {
      await Bun.sleep(100);
    }
  }
  await keeper.stop();
}

if (HOST && !isHostName(HOST)) {
  log.error('CAST_HOST must be only a name, such as "screed.example.com".');
  process.exit(1);
}
let tvs: Tv[];
try {
  tvs = readSettings(await Bun.file(SETTINGS_FILE).text(), SERVER);
} catch (error) {
  log.error(
    `Can't use ${SETTINGS_FILE}: ${(error as Error).message}\nSee cast.example.toml.`,
  );
  process.exit(1);
}

function stopAll() {
  if (!signal.aborted) log.info("Stopping the casts.");
  stopping.abort();
  // Not left for later, because closing the casts takes a while.
  statusFile.remove();
}

mkdirSync(FILES, { recursive: true });
const statusFile = createStatusFile(
  join(FILES, "status.json"),
  tvs.map((tv) => tv.name),
);
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(name, stopAll);
}
if (process.argv.includes("--stop-with-stdin")) {
  // For a program that runs this with no terminal. On Windows it can't easily send
  // Ctrl+C, and its end of the pipe closes even if it crashes.
  process.stdin.on("end", stopAll).on("error", stopAll).resume();
}
await Promise.all(tvs.map(watch));
await relay.stop();
statusFile.remove(); // in case something had it open the first time
process.exit(0);
