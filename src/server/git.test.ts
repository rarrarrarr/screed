import { $ } from "bun";
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readRepos } from "./git";
import type { Repo, Repos } from "../types";

// These run real git in throwaway repos, ignoring this PC's git settings.
const settings = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
const git = (dir: string, ...args: string[]) =>
  $`git -C ${dir} ${args}`.env(settings).quiet();

let temp: string;
let root: string;
let repos: Repos;

const find = (name: string): Repo | undefined =>
  repos.ok.find((repo) => repo.name === name);

async function commit(dir: string, file: string) {
  await writeFile(join(dir, file), file);
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", file);
}

/** A repo with one commit on `main`. */
async function makeRepo(name: string) {
  const dir = join(root, name);
  await mkdir(dir);
  await git(dir, "init", "-b", "main");
  await commit(dir, "first.txt");
  return dir;
}

beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), "screed-"));
  root = join(temp, "repos");
  await mkdir(root);

  await makeRepo("clean");

  const changed = await makeRepo("changed");
  await writeFile(join(changed, "first.txt"), "edited");
  await writeFile(join(changed, "untracked with spaces.txt"), "new");

  // One commit that was never pushed, and two on the remote that aren't here.
  const diverged = await makeRepo("diverged");
  const remote = join(temp, "remote.git");
  await git(root, "clone", "--bare", diverged, remote);
  await git(diverged, "remote", "add", "origin", remote);
  const other = join(temp, "other");
  await git(root, "clone", remote, other);
  await commit(other, "theirs-1.txt");
  await commit(other, "theirs-2.txt");
  await git(other, "push");
  await commit(diverged, "ours.txt");
  await git(diverged, "fetch", "origin");
  await git(diverged, "branch", "--set-upstream-to=origin/main");

  const branch = await makeRepo("on-a-branch");
  await git(branch, "switch", "-c", "feature/thing");
  await commit(branch, "second.txt");

  // What GitHub writes when it merges a pull request.
  const merged = await makeRepo("merged");
  await git(
    merged,
    "remote",
    "add",
    "origin",
    "git@github.com:octocat/hello.git",
  );
  await writeFile(join(merged, "first.txt"), "edited");
  await git(
    merged,
    "commit",
    "-am",
    "Merge pull request #7 from octocat/a-branch",
    "-m",
    "Say hello",
  );

  const empty = join(root, "empty");
  await mkdir(empty);
  await git(empty, "init", "-b", "main");

  await mkdir(join(root, "broken"));
  await writeFile(join(root, "broken", ".git"), "not a real git file");
  await mkdir(join(root, "not-a-repo"));
  await writeFile(join(root, "a-file.txt"), "");

  repos = await readRepos(root);
}, 60_000);

afterAll(() => rm(temp, { recursive: true, force: true, maxRetries: 5 }));

test("a clean repo has no changes", () => {
  expect(find("clean")).toMatchObject({
    branch: "main",
    changes: 0,
    ahead: 0,
    behind: 0,
  });
});

test("edited and untracked files both count as changes", () => {
  expect(find("changed")?.changes).toBe(2);
});

test("commits ahead of and behind the upstream are counted", () => {
  expect(find("diverged")).toMatchObject({ changes: 0, ahead: 1, behind: 2 });
});

test("a branch with no upstream is not ahead", () => {
  expect(find("on-a-branch")).toMatchObject({
    branch: "feature/thing",
    ahead: 0,
    behind: 0,
  });
});

test("a repo git can't read is listed as failed, and the rest still work", () => {
  expect(repos.failed).toEqual(["broken"]);
  expect(repos.ok).toHaveLength(6);
});

test("a check that hangs is given up on, and the rest still work", async () => {
  const root = join(temp, "hanging");
  await mkdir(root);
  for (const name of ["fine", "hangs"]) {
    await cp(join(temp, "repos", "clean"), join(root, name), {
      recursive: true,
    });
  }
  // Git runs this for a list of changed files, and waits for it.
  await git(join(root, "hangs"), "config", "core.fsmonitor", "sleep 8; true");
  const start = Date.now();
  const result = await readRepos(root, null, 2_000);
  expect(Date.now() - start).toBeLessThan(6_000);
  expect(result.failed).toEqual(["hangs"]);
  expect(result.ok.map((repo) => repo.name)).toEqual(["fine"]);
  expect(result.checkedAt).toBeWithin(start, start + 1_000);
}, 20_000);

test("the last commit has its time and message", () => {
  const commit = find("on-a-branch")?.lastCommit;
  expect(commit?.subject).toBe("second.txt");
  expect(Math.abs(Date.now() - (commit?.time ?? 0))).toBeLessThan(120_000);
});

test("a merged pull request is shown by its title", () => {
  expect(find("merged")?.lastCommit?.subject).toBe("Say hello (#7)");
});

test("a repo with no commits yet still works", () => {
  expect(find("empty")).toMatchObject({
    branch: "main",
    changes: 0,
    lastCommit: null,
  });
});

test("a GitHub remote is recognized, and another kind isn't", () => {
  expect(find("merged")?.gitHubName).toBe("octocat/hello");
  expect(find("diverged")?.gitHubName).toBeNull();
  expect(find("clean")?.gitHubName).toBeNull();
});

test("a pull is needed when GitHub has a commit that the local branch lacks", async () => {
  const root = join(temp, "on-github");
  await mkdir(root);
  const dir = join(root, "hello");
  await cp(join(temp, "repos", "on-a-branch"), dir, { recursive: true });
  const url = "https://github.com/octocat/hello.git";
  await git(dir, "remote", "add", "origin", url);
  const id = async (ref: string) =>
    (await git(dir, "rev-parse", ref)).text().trim();
  const [first, second] = [await id("main"), await id("feature/thing")];
  const unknown = "1234567890".repeat(4);

  const isNeeded = async (branch: string, commit: string) => {
    const newest = { branch, commit };
    const repo = { openPRs: 0, pulls: [], checks: null, newest };
    const gitHub = { fetchedAt: 0, repos: { "octocat/hello": repo } };
    const { ok } = await readRepos(root, gitHub);
    return ok[0]?.pullNeeded;
  };
  expect(await isNeeded("main", first)).toBe(false);
  expect(await isNeeded("main", unknown)).toBe(true);
  // It was fetched, but `main` doesn't have it yet.
  expect(await isNeeded("main", second)).toBe(true);
  // Just pushed from here, so GitHub's last answer is behind.
  expect(await isNeeded("feature/thing", first)).toBe(false);
  // There's no such branch here, so it's enough that the commit is.
  expect(await isNeeded("develop", second)).toBe(false);
  expect(await isNeeded("develop", unknown)).toBe(true);
  // Without an answer from GitHub, it doesn't guess.
  expect((await readRepos(root)).ok[0]?.pullNeeded).toBe(false);
}, 20_000);

test("asking about a commit never fetches it", async () => {
  const source = join(temp, "source");
  await cp(join(temp, "repos", "clean"), source, { recursive: true });
  await git(source, "config", "uploadpack.allowFilter", "true");
  await git(source, "config", "uploadpack.allowAnySHA1InWant", "true");
  const root = join(temp, "partial");
  await mkdir(root);
  const dir = join(root, "partial");
  const from = pathToFileURL(source).href;
  // Git fetches whatever is missing from a clone like this, as soon as it's asked about.
  await git(root, "clone", "-o", "source", "--filter=blob:none", from, dir);
  const url = "https://github.com/octocat/hello.git";
  await git(dir, "remote", "add", "origin", url);
  await commit(source, "newer.txt");
  const newer = (await git(source, "rev-parse", "HEAD")).text().trim();

  const newest = { branch: "main", commit: newer };
  const repo = { openPRs: 0, pulls: [], checks: null, newest };
  const gitHub = { fetchedAt: 0, repos: { "octocat/hello": repo } };
  expect((await readRepos(root, gitHub)).ok[0]?.pullNeeded).toBe(true);
  const objects = await git(
    dir,
    "cat-file",
    "--batch-all-objects",
    "--batch-check",
  );
  expect(objects.text()).not.toContain(newer);
}, 20_000);

test("a check never writes to the repo", async () => {
  const dir = join(root, "clean");
  const index = join(dir, ".git", "index");
  // A new time on an unchanged file is what makes a plain `git status` lock and
  // rewrite the index.
  await utimes(
    join(dir, "first.txt"),
    new Date(),
    new Date(Date.now() - 3_600_000),
  );
  const before = await readFile(index);
  await readRepos(root);
  expect(before.equals(await readFile(index))).toBe(true);
});
