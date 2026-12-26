import type { Repo } from "../types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ACTIVE_DAYS = 14;

/**
 * Active repos have a commit in the last 14 days, newest first. Any past `max`
 * join the quiet ones, which are sorted by how much is waiting in them.
 */
export function splitByActivity(repos: Repo[], now: number, max: number) {
  const time = (repo: Repo) => repo.lastCommit?.time ?? 0;
  const byName = (a: Repo, b: Repo) => a.name.localeCompare(b.name);
  const active = repos
    .filter((repo) => now - time(repo) < ACTIVE_DAYS * DAY)
    .sort((a, b) => time(b) - time(a) || byName(a, b))
    .slice(0, max);
  const quiet = repos
    .filter((repo) => !active.includes(repo))
    .sort((a, b) => b.changes - a.changes || b.ahead - a.ahead || byName(a, b));
  return { active, quiet };
}

/** "now", "5m ago", "3h ago", "2d ago" */
export function age(time: number, now: number) {
  const passed = now - time;
  if (passed < MINUTE) return "now";
  if (passed < HOUR) return `${Math.floor(passed / MINUTE)}m ago`;
  if (passed < DAY) return `${Math.floor(passed / HOUR)}h ago`;
  return `${Math.floor(passed / DAY)}d ago`;
}
