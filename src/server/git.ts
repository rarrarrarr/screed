import { $ } from "bun";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { gitHubName } from "./github";
import { log } from "../log";
import type { Repo, Repos } from "../types";

// Without this, `git status` may take the index lock and get in the way of a
// commit running in the same repo.
const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };

const git = (dir: string, ...args: string[]) =>
  $`git -C ${dir} ${args}`.env(env).quiet().nothrow();

/** Reads `git log -1 --format=%ct%n%s%n%b`. */
function readCommit(log: string): Repo["lastCommit"] {
  const [time, subject = "", ...body] = log.split("\n");
  if (!time) return null;
  // GitHub puts the pull request's title in the body, under a subject that only
  // names the branch.
  const pullRequest = subject.match(/^Merge pull request (#\d+) from /)?.[1];
  const title = body.find((line) => line.trim() !== "");
  return {
    time: Number(time) * 1000,
    subject:
      pullRequest && title ? `${title.trim()} (${pullRequest})` : subject,
  };
}

async function checkRepo(root: string, name: string): Promise<Repo | null> {
  const dir = join(root, name);
  // Both of the others fail harmlessly: with no commits yet, or no remote.
  const [status, commit, remote] = await Promise.all([
    git(dir, "status", "--porcelain=v2", "--branch"),
    git(dir, "log", "-1", "--no-show-signature", "--format=%ct%n%s%n%b"),
    git(dir, "remote", "get-url", "origin"),
  ]);
  if (status.exitCode !== 0) {
    log.error(
      `git status failed in ${dir}: ${status.stderr.toString().trim()}`,
    );
    return null;
  }

  const lines = status.stdout.toString().split("\n").filter(Boolean);
  const header = (key: string) =>
    lines.find((line) => line.startsWith(`# ${key} `))?.slice(key.length + 3) ??
    "";
  // "+2 -0"; the line is absent when the branch has no upstream.
  const ab = header("branch.ab").match(/\+(\d+) -(\d+)/);
  return {
    name,
    branch: header("branch.head"),
    changes: lines.filter((line) => !line.startsWith("#")).length,
    ahead: Number(ab?.[1] ?? 0),
    behind: Number(ab?.[2] ?? 0),
    lastCommit: readCommit(commit.stdout.toString()),
    gitHubName: gitHubName(remote.stdout.toString()),
  };
}

/** Read-only status of every git repo directly inside `root`. Never fetches. */
export async function readRepos(root: string): Promise<Repos> {
  const entries = await readdir(root, { withFileTypes: true });
  const names = entries
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(join(root, entry.name, ".git")),
    )
    .map((entry) => entry.name);

  const results = await Promise.all(names.map((name) => checkRepo(root, name)));
  return {
    ok: results.filter((repo) => repo !== null),
    failed: names.filter((_, i) => results[i] === null),
  };
}
