// What every screen needs: a clock, the connection to the server, and helpers.
import type { PlayerMessage } from "../player-message";
import type { GitHub, Repos, State, Weather } from "../types";

const RECONNECT_MS = 3_000;
/** The server sends PC stats every 5 seconds, so this is a few missed in a row. */
const SILENT_MS = 20_000;
/** Longer than two refreshes, so one missed refresh doesn't raise a warning. */
const WEATHER_OLD_MS = 35 * 60_000;
/** Longer than three refreshes, so one missed refresh doesn't raise a warning. */
const GITHUB_OLD_MS = 7 * 60_000;
/** The same, for the check that runs every 30 seconds. */
const REPOS_OLD_MS = 2 * 60_000;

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
/** Such as "Old repo data, from 2:10 PM", or nothing while it's recent. */
export const reposAge = ({ checkedAt }: Repos) =>
  Date.now() - checkedAt > REPOS_OLD_MS
    ? `Old repo data, from ${timeFormat.format(checkedAt)}`
    : "";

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

let socket: WebSocket | null = null;

/** Does nothing while disconnected. The server listens only to pages on a TV. */
export function send(message: PlayerMessage) {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

/**
 * Calls `render` with every new state. Shows `problem` in #problem while disconnected, or
 * when nothing has arrived for a while. `hello` is sent once per connection.
 */
export function connect(
  render: (state: State) => void,
  problem: string,
  hello?: PlayerMessage,
) {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  socket = ws;
  let heardAt = Date.now();
  let greeted = false;

  const reconnect = () => {
    clearInterval(watch);
    // A dead connection can take a long time to close, so stop listening to it now.
    ws.onmessage = ws.onclose = null;
    ws.close();
    showProblem(problem);
    setTimeout(() => connect(render, problem, hello), RECONNECT_MS);
  };

  // A phone that slept or changed networks may never be told that its connection is dead.
  // This compares times, because one long timer could stand still while the phone sleeps.
  const watch = setInterval(() => {
    if (Date.now() - heardAt > SILENT_MS) reconnect();
  }, 1_000);

  ws.onmessage = (event) => {
    heardAt = Date.now();
    showProblem("");
    // Not before this, because `cast` may not have reached the server yet.
    if (hello && !greeted) send(hello);
    greeted = true;
    render(JSON.parse(event.data));
  };
  ws.onclose = reconnect;
}
