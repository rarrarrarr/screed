import { age, splitByActivity } from "./activity";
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
import { byUrgency, statusClass, statusText } from "./pulls";
import type { GitHubRepo, Repo, State } from "../types";

/** With the clock, this fills 3 rows of 5. A fourth row wouldn't fit the text. */
const MAX_CARDS = 14;
/** More than this, and the strip under the cards uses smaller text. */
const CROWDED = 16;

let state: State | null = null;

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function checks(gitHub: GitHubRepo | undefined) {
  if (gitHub?.checks === "passing") return [make("checks", "✓ passing")];
  if (gitHub?.checks === "failing")
    return [make("checks failing", "✗ failing")];
  if (gitHub?.checks === "running") return [make("checks", "… running")];
  return [];
}

function openPRs(gitHub: GitHubRepo | undefined) {
  return gitHub && gitHub.openPRs > 0
    ? [make("prs", plural(gitHub.openPRs, "PR"))]
    : [];
}

/** The most pressing pull request, and how many others there are to show. */
function pull(gitHub: GitHubRepo | undefined) {
  const [first, ...others] = [...(gitHub?.pulls ?? [])].sort(byUrgency);
  if (!first) return [];
  return [
    make(`pull ${statusClass(first)}`, "", [
      make("pull-status", `#${first.number} ${statusText(first)}`),
      ...(others.length > 0 ? [make("", `+${others.length}`)] : []),
    ]),
  ];
}

function arrows(repo: Repo) {
  const ahead = repo.ahead > 0 ? [make("attention", `↑${repo.ahead}`)] : [];
  const behind = repo.behind > 0 ? [make("behind", `↓${repo.behind}`)] : [];
  return [...ahead, ...behind];
}

const pullNeeded = (repo: Repo) =>
  repo.pullNeeded ? [make("attention pull-needed", "pull needed")] : [];

function card(repo: Repo, gitHub: GitHubRepo | undefined, now: number) {
  const changed = repo.changes > 0 ? " changed" : "";
  const hasPull = gitHub?.pulls.length ? " has-pull" : "";
  return make(`panel card${changed}${hasPull}`, "", [
    make("head", "", [make("name", repo.name), ...pullNeeded(repo)]),
    make("row", "", [
      make("branch", repo.branch),
      ...arrows(repo),
      ...(repo.changes > 0
        ? [make("attention changes", plural(repo.changes, "change"))]
        : []),
    ]),
    make("subject", repo.lastCommit?.subject),
    ...pull(gitHub),
    make("row foot", "", [
      make("age", repo.lastCommit ? age(repo.lastCommit.time, now) : ""),
      ...openPRs(gitHub),
      ...checks(gitHub),
    ]),
  ]);
}

function quietRepo(repo: Repo, gitHub: GitHubRepo | undefined) {
  return make("quiet-repo", "", [
    make("name", repo.name),
    ...(repo.changes > 0
      ? [make("attention", plural(repo.changes, "change"))]
      : []),
    ...arrows(repo),
    ...pullNeeded(repo),
    ...(gitHub?.pulls.length ? pull(gitHub) : openPRs(gitHub)),
    // Passing is the normal case, and not worth the space here.
    ...(gitHub?.checks === "failing" ? checks(gitHub) : []),
  ]);
}

function renderRepos({ repos, gitHub }: State) {
  if (!repos) return;
  el("repos-old").textContent = reposAge(repos);
  el("repos-old").hidden = reposAge(repos) === "";
  const now = Date.now();
  const onGitHub = (repo: Repo) =>
    repo.gitHubName ? gitHub?.repos[repo.gitHubName] : undefined;
  const { active, quiet } = splitByActivity(repos.ok, now, MAX_CARDS);

  const cells = active.length + 1;
  const columns =
    cells <= 2 ? cells : cells <= 4 ? 2 : cells <= 6 ? 3 : cells <= 12 ? 4 : 5;
  const cards = el("cards");
  cards.style.setProperty("--columns", String(columns));
  const rows = Math.ceil(cells / columns);
  cards.dataset.rows = String(rows);
  // The clock stays where it is: redrawing it would blank it until the next minute.
  cards.querySelectorAll(".card").forEach((old) => old.remove());
  cards.append(...active.map((repo) => card(repo, onGitHub(repo), now)));

  el("quiet").replaceChildren(
    make("quiet-label", "Other repos"),
    ...repos.failed.map((name) =>
      make("quiet-repo", "", [
        make("name", name),
        make("attention", "can't read"),
      ]),
    ),
    ...quiet.map((repo) => quietRepo(repo, onGitHub(repo))),
  );
  const others = quiet.length + repos.failed.length;
  el("quiet").hidden = others === 0;
  // Three rows of cards leave no room for the extra line that these can take.
  const hasPulls = quiet.some((repo) => onGitHub(repo)?.pulls.length);
  el("quiet").classList.toggle(
    "crowded",
    others > CROWDED || (rows > 2 && hasPulls),
  );
}

function renderGitHubAge({ repos, gitHub }: State) {
  const wanted = repos?.ok.some((repo) => repo.gitHubName) ?? false;
  const old = gitHub ? isGitHubOld(gitHub) : false;
  el("github-age").textContent = !wanted
    ? ""
    : !gitHub
      ? "No GitHub data yet"
      : `${old ? "Old GitHub data, from" : "GitHub checked"} ${timeFormat.format(gitHub.fetchedAt)}`;
  el("github-age").classList.toggle("attention", old);
}

function renderWeather({ weather }: State) {
  if (!weather) return;
  const old = isOld(weather);
  el("weather").textContent = `${degrees(weather.tempF)} ${weather.summary}`;
  el("weather-old").hidden = !old;
  el("weather-old").textContent =
    `Old forecast, from ${timeFormat.format(weather.fetchedAt)}`;
  el("weather-source").textContent = `Weather data by ${weather.source}`;
}

function render() {
  if (!state) return;
  renderRepos(state);
  renderGitHubAge(state);
  renderWeather(state);
}

// Redrawing every minute keeps the ages right and notices old data, even when the
// server has stopped.
startClock(render);
connect((next) => {
  state = next;
  render();
}, "Reconnecting, everything but the time may be old");
