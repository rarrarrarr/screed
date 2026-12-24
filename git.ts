import { $ } from "bun";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Repo, Repos } from "./types";

// Without this, `git status` may take the index lock and get in the way of a
// commit running in the same repo.
const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };

async function checkRepo(root: string, name: string): Promise<Repo | null> {
  const dir = join(root, name);
  const result = await $`git -C ${dir} status --porcelain=v2 --branch`
    .env(env)
    .quiet()
    .nothrow();
  if (result.exitCode !== 0) {
    console.error(`git status failed in ${dir}: ${result.stderr.toString().trim()}`);
    return null;
  }

  const lines = result.stdout.toString().split("\n").filter(Boolean);
  const header = (key: string) =>
    lines.find((line) => line.startsWith(`# ${key} `))?.slice(key.length + 3) ?? "";
  // "+2 -0"; the line is absent when the branch has no upstream.
  const ab = header("branch.ab").match(/\+(\d+) -(\d+)/);
  return {
    name,
    branch: header("branch.head"),
    changes: lines.filter((line) => !line.startsWith("#")).length,
    ahead: Number(ab?.[1] ?? 0),
    behind: Number(ab?.[2] ?? 0),
  };
}

/** Read-only status of every git repo directly inside `root`. Never fetches. */
export async function readRepos(root: string): Promise<Repos> {
  const entries = await readdir(root, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, ".git")))
    .map((entry) => entry.name);

  const results = await Promise.all(names.map((name) => checkRepo(root, name)));
  return {
    ok: results.filter((repo) => repo !== null),
    failed: names.filter((_, i) => results[i] === null),
  };
}
