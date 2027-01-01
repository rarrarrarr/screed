import {
  connect,
  degrees,
  el,
  isGitHubOld,
  isOld,
  make,
  reposAge,
  startClock,
  timeFormat,
} from "./page";
import { allPulls, statusClass, statusText } from "./pulls";
import { renderVideo } from "./video";
import type {
  GitHub,
  PcSample,
  PcStats,
  Repo,
  Repos,
  State,
  Weather,
} from "../types";

const HOURS_SHOWN = 10;
/** More than this would leave too little room for the repos. */
const MAX_PULLS = 8;
const TEN_MINUTES = 10 * 60_000;

const hourFormat = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  hour12: true,
});

let weather: Weather | null = null;
let repos: Repos | null = null;
let gitHub: GitHub | null = null;

function renderWeather() {
  if (!weather) return;
  const now = Date.now();

  el("temp").textContent = degrees(weather.tempF);
  el("summary").textContent = weather.summary;
  el("range").textContent =
    `High ${degrees(weather.highF)} · Low ${degrees(weather.lowF)}`;
  el("feels").textContent = `Feels like ${degrees(weather.feelsLikeF)}`;
  el("wind").textContent = `Wind ${Math.round(weather.windMph)} mph`;
  el("sunrise").textContent = `Sunrise ${timeFormat.format(weather.sunrise)}`;
  el("sunset").textContent = `Sunset ${timeFormat.format(weather.sunset)}`;

  const hours = weather.hours
    .filter((hour) => hour.time > now)
    .slice(0, HOURS_SHOWN);
  el("hours").replaceChildren(
    make("hour labels", "", [
      make("", " "),
      make("", "Temp"),
      make("", "Precip"),
    ]),
    ...hours.map((hour) =>
      make("hour", "", [
        make("", hourFormat.format(hour.time)),
        make("hour-temp", degrees(hour.tempF)),
        make("", `${hour.precipPercent}%`),
      ]),
    ),
  );

  const old = isOld(weather);
  el("weather-age").textContent =
    `${old ? "Old forecast, from" : "Updated"} ${timeFormat.format(weather.fetchedAt)}`;
  el("weather-age").classList.toggle("attention", old);
  const source = `Weather data by ${weather.source}`;
  el("weather-source").textContent = source;

  // The short version, for when a video takes the weather's place.
  el("strip-weather").textContent =
    `${degrees(weather.tempF)} ${weather.summary}`;
  el("strip-note").textContent = old ? el("weather-age").textContent : source;
  el("strip-note").classList.toggle("attention", old);
}

/** Such as "340 Kbps", "4.2 Mbps" or "87 Mbps". */
function speed(mbps: number) {
  const kbps = Math.round(mbps * 1000);
  if (kbps < 1000) return `${kbps} Kbps`;
  if (mbps < 1000) return `${mbps.toFixed(mbps < 9.95 ? 1 : 0)} Mbps`;
  return `${(mbps / 1000).toFixed(1)} Gbps`;
}

/** Such as "3d 4h", "4h 12m" or "12m". */
function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

/**
 * One bar per 10 minutes, 144 in all, from 0 to 100%. Times the server was off
 * have no bar, so they show as gaps.
 */
function bars(history: PcSample[], value: (sample: PcSample) => number) {
  const start = Date.now() - 144 * TEN_MINUTES;
  return history
    .map((sample) => {
      const left = ((sample.time - start) / TEN_MINUTES).toFixed(2);
      return `M${left} 100v${-Math.min(100, Math.max(0, value(sample)))}h1V100z`;
    })
    .join("");
}

/**
 * A network speed has no 100%, so the top of its chart is the busiest 10 minutes of the
 * day, which is written underneath.
 */
function renderSpeed(
  id: "down" | "up",
  now: number | undefined,
  history: PcSample[],
) {
  el(id).textContent = now === undefined ? "–" : speed(now);
  const top = Math.max(0, ...history.map((sample) => sample[id] ?? 0));
  el(`${id}-chart`).setAttribute(
    "d",
    top > 0 ? bars(history, (sample) => ((sample[id] ?? 0) / top) * 100) : "",
  );
  el(`${id}-top`).textContent = top > 0 ? `peak avg ${speed(top)}` : "now";
}

function renderPc(pc: PcStats, history: PcSample[]) {
  el("cpu").textContent = `${Math.round(pc.cpuPercent)}%`;
  el("cpu-chart").setAttribute(
    "d",
    bars(history, (sample) => sample.cpu),
  );
  // From 100 GB there's no room for the decimal.
  const ramUsed = pc.ramUsedGB.toFixed(pc.ramTotalGB < 100 ? 1 : 0);
  el("ram").textContent = `${ramUsed} / ${Math.round(pc.ramTotalGB)} GB`;
  el("ram-chart").setAttribute(
    "d",
    bars(history, (sample) => sample.ram),
  );
  renderSpeed("down", pc.network?.downMbps, history);
  renderSpeed("up", pc.network?.upMbps, history);
  el("gpu").textContent =
    pc.gpuPercent === null ? "–" : `${Math.round(pc.gpuPercent)}%`;
  el("uptime").textContent = duration(pc.uptimeSeconds);
  el("disk-label").textContent = pc.disk;
  el("disk").textContent = `${Math.round(pc.diskFreeGB)} GB free`;
  el("disk-meter").style.width =
    `${(1 - pc.diskFreeGB / pc.diskTotalGB) * 100}%`;
}

/** A heading and a row for each. Nothing if there are none, unless the data is old. */
function pullRows(repos: Repo[], gitHub: GitHub | null) {
  const pulls = allPulls(repos, gitHub);
  const old = gitHub !== null && isGitHubOld(gitHub);
  if (pulls.length === 0 && !old) return { headings: [], rows: [] };
  const hidden = pulls.length - MAX_PULLS;
  return {
    headings: [
      make("divider", "", [
        make("", `Pull requests${hidden > 0 ? ` · ${hidden} more` : ""}`),
        ...(old
          ? [
              make(
                "attention",
                `Old GitHub data, from ${timeFormat.format(gitHub.fetchedAt)}`,
              ),
            ]
          : []),
      ]),
    ],
    rows: pulls
      .slice(0, MAX_PULLS)
      .map(({ repo, pull }) =>
        make("pull", "", [
          make("name", repo),
          make("branch", `#${pull.number} ${pull.title}`),
          make(`status ${statusClass(pull)}`, statusText(pull)),
        ]),
      ),
  };
}

function renderRepos() {
  if (!repos) return;
  const { ok, failed } = repos;
  const needsAttention = (repo: Repo) =>
    repo.changes > 0 || repo.ahead > 0 || repo.pullNeeded;
  const byName = (a: Repo, b: Repo) => a.name.localeCompare(b.name);
  const busy = ok
    .filter(needsAttention)
    .sort((a, b) => b.changes - a.changes || byName(a, b));
  const clean = ok.filter((repo) => !needsAttention(repo)).sort(byName);
  const arrows = (repo: Repo) =>
    [repo.ahead > 0 && `↑${repo.ahead}`, repo.behind > 0 && `↓${repo.behind}`]
      .filter(Boolean)
      .join(" ");

  const total = ok.length + failed.length;
  const changed = ok.filter((repo) => repo.changes > 0).length;
  const ahead = ok.filter((repo) => repo.ahead > 0).length;
  const old = reposAge(repos);
  el("repo-totals").textContent =
    old || `${total} total · ${changed} changed · ${ahead} ahead`;
  el("repo-totals").classList.toggle("attention", old !== "");

  const rows = [
    ...failed.map((name) =>
      make("repo", "", [
        make("name", name),
        make("branch"),
        make("arrows"),
        make("changes", "can't read"),
      ]),
    ),
    ...busy.map((repo) =>
      make("repo", "", [
        make("name", repo.name),
        make("branch", repo.branch),
        make("arrows", arrows(repo)),
        ...(repo.pullNeeded ? [make("pull-needed", "pull needed")] : []),
        make("changes", repo.changes > 0 ? String(repo.changes) : ""),
      ]),
    ),
  ];
  const cleanCells = clean.map((repo) => {
    // The branch is only worth the space here when it's an unusual one.
    const branch = ["main", "master"].includes(repo.branch) ? "" : repo.branch;
    return make("clean-repo", "", [
      make("name", repo.name),
      make("branch", [branch, arrows(repo)].join(" ").trim()),
    ]);
  });

  const pulls = pullRows(ok, gitHub);
  // Without pull requests above them, these rows need no heading.
  const rowsHeading =
    pulls.headings.length > 0 && rows.length > 0
      ? [make("divider", "Changed, ahead or behind")]
      : [];
  el("repo-list").replaceChildren(
    ...pulls.headings,
    ...pulls.rows,
    ...rowsHeading,
    ...rows,
    ...(clean.length > 0
      ? [make("divider", "Clean"), make("clean", "", cleanCells)]
      : []),
  );
  // Height of the list in full-size rows. The CSS shrinks the rows to fit it.
  const cleanRows = clean.length > 0 ? 1 + Math.ceil(clean.length / 2) : 0;
  const smallRows = pulls.headings.length + rowsHeading.length + cleanRows;
  el("repo-list").style.setProperty(
    "--rows",
    String(pulls.rows.length + rows.length + smallRows * 0.8),
  );
}

function render(state: State) {
  ({ weather, repos, gitHub } = state);
  if (!state.weatherSetUp) el("summary").textContent = "Set WEATHER_LOCATION";
  renderWeather();
  if (state.pc) renderPc(state.pc, state.pcHistory);
  renderRepos();
  renderVideo(state.video, state.isPlayer);
}

// Redrawing these every minute drops hours that have passed and notices old data, even
// when the server has stopped.
startClock(() => {
  renderWeather();
  renderRepos();
});
connect(render, "Reconnecting, repos, PRs and PC stats may be old", {
  type: "ready",
});
