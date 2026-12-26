import type { GitHub, PullRequest, Repo } from "../types";

/** What to call each status on screen, most pressing first. */
const STATUSES: Record<PullRequest["status"], string> = {
  conflicts: "has conflicts",
  failing: "checks failing",
  changes: "changes requested",
  review: "needs review",
  update: "needs updating",
  ready: "ready to merge",
  running: "checks running",
};
const ORDER = Object.keys(STATUSES);

export const statusText = (pull: PullRequest) => STATUSES[pull.status];

/** The class that gives a status its color. */
export function statusClass({ status }: PullRequest) {
  if (status === "ready" || status === "running") return status;
  return status === "conflicts" || status === "failing"
    ? "failing"
    : "attention";
}

/** Most pressing first, and the oldest first among equals. */
export const byUrgency = (a: PullRequest, b: PullRequest) =>
  ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.number - b.number;

/** The pull requests of every repo, each with the name its repo has on this PC. */
export function allPulls(repos: Repo[], gitHub: GitHub | null) {
  return Object.entries(gitHub?.repos ?? {})
    .flatMap(([gitHubName, { pulls }]) => {
      // Two folders can be clones of the same repo, so take only the first.
      const repo = repos.find((repo) => repo.gitHubName === gitHubName);
      return repo ? pulls.map((pull) => ({ repo: repo.name, pull })) : [];
    })
    .sort((a, b) => byUrgency(a.pull, b.pull) || a.repo.localeCompare(b.repo));
}
