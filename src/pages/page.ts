// What every screen needs: a clock, the connection to the server, and helpers.
import type { GitHub, State, Weather } from "../types";

const RECONNECT_MS = 3_000;
/** Longer than two refreshes, so one missed refresh doesn't raise a warning. */
const WEATHER_OLD_MS = 35 * 60_000;
/** Longer than three refreshes, so one missed refresh doesn't raise a warning. */
const GITHUB_OLD_MS = 7 * 60_000;

export const timeFormat = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const dateFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
});

export const el = (id: string) => document.getElementById(id)!;

/** Always sets text, never HTML: repo and branch names can contain anything. */
export function make(className: string, text = "", children: Node[] = []) {
  const node = document.createElement("div");
  node.className = className;
  node.textContent = text;
  node.append(...children);
  return node;
}

export const degrees = (f: number) => `${Math.round(f)}°`;
export const isOld = (weather: Weather) =>
  Date.now() - weather.fetchedAt > WEATHER_OLD_MS;
export const isGitHubOld = (gitHub: GitHub) =>
  Date.now() - gitHub.fetchedAt > GITHUB_OLD_MS;

/** Fills in #time, #ampm and #date, and calls `onMinute` whenever the minute changes. */
export function startClock(onMinute: () => void) {
  const now = new Date();
  const parts = timeFormat.formatToParts(now);
  const part = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const time = `${part("hour")}:${part("minute")}`;
  if (el("time").textContent !== time) {
    el("time").textContent = time;
    el("ampm").textContent = part("dayPeriod");
    el("date").textContent = dateFormat.format(now);
    onMinute();
  }
  // Aim for the start of the next second so the minute flips on time.
  setTimeout(() => startClock(onMinute), 1000 - now.getMilliseconds());
}

function showProblem(text: string) {
  el("problem").textContent = text;
  el("problem").hidden = text === "";
}

/** Calls `render` with every new state. Shows `problem` in #problem while disconnected. */
export function connect(render: (state: State) => void, problem: string) {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onmessage = (event) => {
    showProblem("");
    render(JSON.parse(event.data));
  };
  ws.onclose = () => {
    showProblem(problem);
    setTimeout(() => connect(render, problem), RECONNECT_MS);
  };
}
