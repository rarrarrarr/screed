import type { PcStats, Repo, Repos, State, Weather } from "./types";

const RECONNECT_MS = 3_000;
const HOURS_SHOWN = 10;
/** Longer than two refreshes, so one missed refresh doesn't raise a warning. */
const WEATHER_OLD_MS = 35 * 60_000;

const el = (id: string) => document.getElementById(id)!;

/** Always sets text, never HTML: repo and branch names can contain anything. */
function make(className: string, text = "", children: Node[] = []) {
  const node = document.createElement("div");
  node.className = className;
  node.textContent = text;
  node.append(...children);
  return node;
}

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
const hourFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: true });
const dateFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" });

let weather: Weather | null = null;

function tick() {
  const now = new Date();
  const parts = timeFormat.formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const time = `${part("hour")}:${part("minute")}`;
  if (el("time").textContent !== time) {
    el("time").textContent = time;
    el("ampm").textContent = part("dayPeriod");
    el("date").textContent = dateFormat.format(now);
    // Drops hours that have passed and notices an old forecast, even when the
    // server has stopped.
    renderWeather();
  }
  // Aim for the start of the next second so the minute flips on time.
  setTimeout(tick, 1000 - now.getMilliseconds());
}

function renderWeather() {
  if (!weather) return;
  const now = Date.now();
  const degrees = (f: number) => `${Math.round(f)}°`;

  el("temp").textContent = degrees(weather.tempF);
  el("summary").textContent = weather.summary;
  el("range").textContent = `High ${degrees(weather.highF)} · Low ${degrees(weather.lowF)}`;
  el("feels").textContent = `Feels like ${degrees(weather.feelsLikeF)}`;
  el("wind").textContent = `Wind ${Math.round(weather.windMph)} mph`;
  el("sunrise").textContent = `Sunrise ${timeFormat.format(weather.sunrise)}`;
  el("sunset").textContent = `Sunset ${timeFormat.format(weather.sunset)}`;

  const hours = weather.hours.filter((hour) => hour.time > now).slice(0, HOURS_SHOWN);
  el("hours").replaceChildren(
    make("hour labels", "", [make("", " "), make("", "Temp"), make("", "Precip")]),
    ...hours.map((hour) =>
      make("hour", "", [
        make("", hourFormat.format(hour.time)),
        make("hour-temp", degrees(hour.tempF)),
        make("", `${hour.precipPercent}%`),
      ]),
    ),
  );

  const old = now - weather.fetchedAt > WEATHER_OLD_MS;
  el("weather-age").textContent = `${old ? "Old forecast, from" : "Updated"} ${timeFormat.format(weather.fetchedAt)}`;
  el("weather-age").classList.toggle("attention", old);
  el("weather-source").textContent = `Weather data by ${weather.source}`;
}

function renderPc(pc: PcStats) {
  const meter = (id: string, fraction: number) => {
    el(id).style.width = `${Math.min(100, Math.max(0, fraction * 100))}%`;
  };
  el("cpu").textContent = `${Math.round(pc.cpuPercent)}%`;
  meter("cpu-meter", pc.cpuPercent / 100);
  el("ram").textContent = `${pc.ramUsedGB.toFixed(1)} / ${Math.round(pc.ramTotalGB)} GB`;
  meter("ram-meter", pc.ramUsedGB / pc.ramTotalGB);
  el("disk-label").textContent = pc.disk;
  el("disk").textContent = `${Math.round(pc.diskFreeGB)} GB free`;
  meter("disk-meter", 1 - pc.diskFreeGB / pc.diskTotalGB);
}

function renderRepos({ ok, failed }: Repos) {
  const needsAttention = (repo: Repo) => repo.changes > 0 || repo.ahead > 0;
  const byName = (a: Repo, b: Repo) => a.name.localeCompare(b.name);
  const busy = ok.filter(needsAttention).sort((a, b) => b.changes - a.changes || byName(a, b));
  const clean = ok.filter((repo) => !needsAttention(repo)).sort(byName);
  const arrows = (repo: Repo) =>
    [repo.ahead > 0 && `↑${repo.ahead}`, repo.behind > 0 && `↓${repo.behind}`].filter(Boolean).join(" ");

  const total = ok.length + failed.length;
  const changed = ok.filter((repo) => repo.changes > 0).length;
  const ahead = ok.filter((repo) => repo.ahead > 0).length;
  el("repo-totals").textContent = `${total} total · ${changed} changed · ${ahead} ahead`;

  const rows = [
    ...failed.map((name) =>
      make("repo", "", [make("name", name), make("branch"), make("arrows"), make("changes", "can't read")]),
    ),
    ...busy.map((repo) =>
      make("repo", "", [
        make("name", repo.name),
        make("branch", repo.branch),
        make("arrows", arrows(repo)),
        make("changes", repo.changes > 0 ? String(repo.changes) : ""),
      ]),
    ),
  ];
  const cleanCells = clean.map((repo) => {
    // The branch is only worth the space here when it's an unusual one.
    const branch = ["main", "master"].includes(repo.branch) ? "" : repo.branch;
    return make("clean-repo", "", [make("name", repo.name), make("branch", [branch, arrows(repo)].join(" ").trim())]);
  });

  el("repo-list").replaceChildren(
    ...rows,
    ...(clean.length > 0 ? [make("divider", "Clean"), make("clean", "", cleanCells)] : []),
  );
  // Height of the list in full-size rows. The CSS shrinks the rows to fit it.
  const cleanRows = clean.length > 0 ? 1 + Math.ceil(clean.length / 2) : 0;
  el("repo-list").style.setProperty("--rows", String(rows.length + cleanRows * 0.8));
}

function showProblem(text: string) {
  el("problem").textContent = text;
  el("problem").hidden = text === "";
}

function render(state: State) {
  showProblem("");
  weather = state.weather;
  if (!state.weatherSetUp) el("summary").textContent = "Set WEATHER_LOCATION";
  renderWeather();
  if (state.pc) renderPc(state.pc);
  if (state.repos) renderRepos(state.repos);
}

function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onmessage = (event) => render(JSON.parse(event.data));
  ws.onclose = () => {
    showProblem("Reconnecting, repos and PC stats may be old");
    setTimeout(connect, RECONNECT_MS);
  };
}

tick();
connect();
