import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { gitHubName } from "./github";
import { log } from "../log";
import type { GitHub, GitHubRepo, Repo, Repos } from "../types";

// Without this, `git status` may take the index lock and get in the way of a
// commit running in the same repo.
const env = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: "0",
  // And without this, asking a partial clone about a commit it lacks would fetch it.
  GIT_NO_LAZY_FETCH: "1",
};

/** All repos together normally take about a second. */
const TIMEOUT_MS = 15_000;

/** Runs git in `dir`, and fails if it takes too long. */
async function git(dir: string, timeoutMs: number, ...args: string[]) {
  const child = Bun.spawn(["git", "-C", dir, ...args], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    child.kill();
    late.reject(new Error(`git ${args[0]} took over ${timeoutMs / 1000} s`));
  }, timeoutMs);
  try {
    // Something that git started could keep these open after git itself is gone, so this
    // mustn't wait for them to close once the time is up.
    const [stdout, stderr, exitCode] = await Promise.race([
      Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]),
      late.promise,
    ]);
    return { stdout, stderr, exitCode };
  } finally {
    clearTimeout(timer);
  }
}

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

/** Whether the local copy of GitHub's default branch lacks its newest commit. */
async function isPullNeeded(
  dir: string,
  timeoutMs: number,
  { branch, commit }: NonNullable<GitHubRepo["newest"]>,
) {
  const local = `refs/heads/${branch}`;
  const contains = ["merge-base", "--is-ancestor", commit, local];
  const { exitCode } = await git(dir, timeoutMs, ...contains);
  if (exitCode === 0) return false;
  if (exitCode === 1) return true;
  // Either the commit isn't here at all, or there's no such branch here to be out of date.
  const exists = await git(dir, timeoutMs, "cat-file", "-e", commit);
  return exists.exitCode !== 0;
}

async function checkRepo(
  root: string,
  name: string,
  gitHub: GitHub | null,
  timeoutMs: number,
): Promise<Repo> {
  const dir = join(root, name);
  // Both of the others fail harmlessly: with no commits yet, or no remote.
  const [status, commit, remote] = await Promise.all([
    git(dir, timeoutMs, "status", "--porcelain=v2", "--branch"),
    git(
      dir,
      timeoutMs,
      "log",
      "-1",
      "--no-show-signature",
      "--format=%ct%n%s%n%b",
    ),
    git(dir, timeoutMs, "remote", "get-url", "origin"),
  ]);
  if (status.exitCode !== 0) {
    throw new Error(`git status failed: ${status.stderr.trim()}`);
  }

  const lines = status.stdout.split("\n").filter(Boolean);
  const header = (key: string) =>
    lines.find((line) => line.startsWith(`# ${key} `))?.slice(key.length + 3) ??
    "";
  // "+2 -0"; the line is absent when the branch has no upstream.
  const ab = header("branch.ab").match(/\+(\d+) -(\d+)/);
  const onGitHub = gitHubName(remote.stdout);
  const newest = onGitHub ? gitHub?.repos[onGitHub]?.newest : undefined;
  return {
    name,
    branch: header("branch.head"),
    changes: lines.filter((line) => !line.startsWith("#")).length,
    ahead: Number(ab?.[1] ?? 0),
    behind: Number(ab?.[2] ?? 0),
    pullNeeded: newest ? await isPullNeeded(dir, timeoutMs, newest) : false,
    lastCommit: readCommit(commit.stdout),
    gitHubName: onGitHub,
  };
}

/**
 * Read-only status of every git repo directly inside `root`. Never fetches. One that takes
 * too long counts as failed, so it can't hold up the others. `gitHub` is GitHub's last
 * answer, which is how it knows that a pull is needed.
 */
export async function readRepos(
  root: string,
  gitHub: GitHub | null = null,
  timeoutMs = TIMEOUT_MS,
): Promise<Repos> {
  const checkedAt = Date.now();
  const entries = await readdir(root, { withFileTypes: true });
  const names = entries
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(join(root, entry.name, ".git")),
    )
    .map((entry) => entry.name);

  const results = await Promise.all(
    names.map((name) =>
      checkRepo(root, name, gitHub, timeoutMs).catch((error: Error) => {
        log.error(`Can't read ${join(root, name)}: ${error.message}`);
        return null;
      }),
    ),
  );
  return {
    checkedAt,
    ok: results.filter((repo) => repo !== null),
    failed: names.filter((_, i) => results[i] === null),
  };
}
