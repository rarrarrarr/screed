import { expect, test } from "bun:test";
import { buildQuery, fetchGitHub, gitHubName, readReply } from "./github";

// Nothing here runs `gh` or goes over the network.

test("GitHub remotes are recognized in every form git uses", () => {
  for (const url of [
    "git@github.com:octocat/hello.world.git\n",
    "ssh://git@github.com/octocat/hello.world.git",
    "https://github.com/octocat/hello.world.git",
    "https://github.com/octocat/hello.world",
    "https://token@github.com/octocat/hello.world/",
  ]) {
    expect(gitHubName(url)).toBe("octocat/hello.world");
  }
});

test("other remotes are ignored", () => {
  for (const url of [
    "",
    "C:/repos/thing.git",
    "https://gitlab.com/a/b.git",
    "https://github.com.evil.example/a/b",
    "https://evil.example/github.com/a/b",
  ]) {
    expect(gitHubName(url)).toBeNull();
  }
});

test("the query only reads, and asks about every repo", () => {
  const query = buildQuery(["octocat/one", "octocat/two"]);
  expect(query).toStartWith("query {");
  expect(query).toContain('r0: repository(owner: "octocat", name: "one")');
  expect(query).toContain('r1: repository(owner: "octocat", name: "two")');
});

test("a reply becomes checks and open pull requests", () => {
  const repo = (state: string | null, totalCount = 0) => ({
    pullRequests: { totalCount },
    defaultBranchRef: {
      target: { statusCheckRollup: state === null ? null : { state } },
    },
  });
  const names = [
    "o/passing",
    "o/failing",
    "o/error",
    "o/running",
    "o/no-checks",
    "o/empty",
    "o/missing",
  ];
  const data = {
    r0: repo("SUCCESS", 2),
    r1: repo("FAILURE"),
    r2: repo("ERROR"),
    r3: repo("PENDING"),
    r4: repo(null),
    r5: { pullRequests: { totalCount: 0 }, defaultBranchRef: null },
    r6: null,
  };
  expect(readReply(names, { data })).toEqual({
    "o/passing": { openPRs: 2, checks: "passing" },
    "o/failing": { openPRs: 0, checks: "failing" },
    "o/error": { openPRs: 0, checks: "failing" },
    "o/running": { openPRs: 0, checks: "running" },
    "o/no-checks": { openPRs: 0, checks: null },
    "o/empty": { openPRs: 0, checks: null },
  });
});

test("GitHub isn't asked anything when no repo is on it", async () => {
  expect((await fetchGitHub([])).repos).toEqual({});
});
