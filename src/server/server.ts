import { join, resolve } from "node:path";
import { readRepos } from "./git";
import { fetchGitHub } from "./github";
import glance from "../pages/glance.html";
import { openHistory } from "./history";
import { log, startLog } from "../log";
import { readPcStats } from "./pc";
import type { State } from "../types";
import wall from "../pages/wall.html";
import { fetchWeather } from "./weather";

startLog("server");

/** The top folder of the project, where settings and data are kept. */
const PROJECT = resolve(import.meta.dir, "../..");
const PORT = Number(process.env.PORT ?? 4321);
const REPOS_ROOT = process.env.REPOS_ROOT ?? resolve(PROJECT, "..");
// "latitude,longitude". No default: this repo is public, and it's someone's home.
const WEATHER_LOCATION = process.env.WEATHER_LOCATION ?? "";
const HISTORY_FILE =
  process.env.HISTORY_FILE ?? join(PROJECT, "history.sqlite");

const PC_REFRESH_MS = 5_000;
const GIT_REFRESH_MS = 30_000;
const GITHUB_REFRESH_MS = 2 * 60_000;
const WEATHER_REFRESH_MS = 15 * 60_000;
const WEATHER_RETRY_MS = 60_000;

const state: State = {
  repos: null,
  gitHub: null,
  weather: null,
  weatherSetUp: WEATHER_LOCATION !== "",
  pc: null,
  pcHistory: [],
};

const server = Bun.serve({
  // Only this PC can connect, which is all that casting a Chrome tab needs.
  hostname: "127.0.0.1",
  port: PORT,
  development: process.env.NODE_ENV !== "production",
  routes: {
    "/": glance,
    "/wall": wall,
    "/ws": (req, server) => {
      // Browsers let any website open a WebSocket to localhost, so accept only
      // our own pages.
      if (req.headers.get("origin") !== new URL(req.url).origin) {
        return new Response("Forbidden", { status: 403 });
      }
      if (server.upgrade(req)) return;
      return new Response("Expected a WebSocket", { status: 426 });
    },
  },
  fetch: () => new Response("Not found", { status: 404 }),
  websocket: {
    open(ws) {
      ws.subscribe("state");
      ws.send(JSON.stringify(state));
    },
    message() {},
  },
});

/** Runs `refresh` forever. When it fails, the last values stay on screen. */
async function keepFresh(
  refresh: () => Promise<void>,
  everyMs: number,
  retryMs = everyMs,
) {
  let wait = everyMs;
  try {
    await refresh();
    server.publish("state", JSON.stringify(state));
  } catch (error) {
    log.error("Refresh failed:", error);
    wait = retryMs;
  }
  // Scheduled after the work finishes, so slow refreshes never pile up.
  setTimeout(() => keepFresh(refresh, everyMs, retryMs), wait);
}

keepFresh(async () => {
  state.repos = await readRepos(REPOS_ROOT);
}, GIT_REFRESH_MS).then(() =>
  // After the first git check, because that finds out which repos to ask about.
  keepFresh(async () => {
    if (!state.repos) throw new Error("No repos to ask GitHub about yet");
    const names = state.repos.ok
      .map((repo) => repo.gitHubName)
      .filter((name) => name !== null);
    state.gitHub = await fetchGitHub([...new Set(names)]);
  }, GITHUB_REFRESH_MS),
);

// The charts are a nicety, so trouble with the file mustn't stop anything else.
let history: ReturnType<typeof openHistory> | null = null;
try {
  history = openHistory(HISTORY_FILE);
  state.pcHistory = history.last24Hours(Date.now());
} catch (error) {
  log.error(`No PC history: can't use ${HISTORY_FILE}:`, error);
}

keepFresh(async () => {
  // The first reading covers only the moment since the server started.
  const first = state.pc === null;
  const pc = await readPcStats();
  state.pc = pc;
  if (first || !history) return;
  const now = Date.now();
  try {
    const ramPercent = (pc.ramUsedGB / pc.ramTotalGB) * 100;
    history.save(now, pc.cpuPercent, ramPercent, pc.network);
    state.pcHistory = history.last24Hours(now);
  } catch (error) {
    log.error("Saving PC history failed:", error);
  }
}, PC_REFRESH_MS);

if (state.weatherSetUp) {
  const [latitude = "", longitude = ""] = WEATHER_LOCATION.split(",");
  keepFresh(
    async () => {
      state.weather = await fetchWeather(latitude.trim(), longitude.trim());
    },
    WEATHER_REFRESH_MS,
    WEATHER_RETRY_MS,
  );
} else {
  log.warn("No weather: WEATHER_LOCATION is not set. See README.md.");
}
log.info(`Glance:   ${server.url}`);
log.info(`Dev wall: ${server.url}wall`);
log.info(`Repos in: ${REPOS_ROOT}`);
