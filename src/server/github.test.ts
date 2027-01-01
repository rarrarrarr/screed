import { expect, test } from "bun:test";
import {
  buildQuery,
  fetchGitHub,
  gitHubName,
  pullStatus,
  readReply,
} from "./github";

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
    viewerPermission: "ADMIN",
    pullRequests: { totalCount, nodes: [] },
    defaultBranchRef: {
      name: "main",
      target: {
        oid: "abc",
        statusCheckRollup: state === null ? null : { state },
      },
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
    r5: { ...repo(null), defaultBranchRef: null },
    r6: null,
  };
  const newest = { branch: "main", commit: "abc" };
  expect(readReply(names, { data })).toEqual({
    "o/passing": { openPRs: 2, pulls: [], checks: "passing", newest },
    "o/failing": { openPRs: 0, pulls: [], checks: "failing", newest },
    "o/error": { openPRs: 0, pulls: [], checks: "failing", newest },
    "o/running": { openPRs: 0, pulls: [], checks: "running", newest },
    "o/no-checks": { openPRs: 0, pulls: [], checks: null, newest },
    "o/empty": { openPRs: 0, pulls: [], checks: null },
  });
});

/** One that's ready to merge, unless `more` says otherwise. */
const pull = (more: Partial<Parameters<typeof pullStatus>[0]> = {}) => ({
  number: 1,
  title: "Try it",
  isDraft: false,
  viewerDidAuthor: true,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  reviewDecision: null,
  statusCheckRollup: { state: "SUCCESS" },
  ...more,
});

test("a pull request's status says what it needs", () => {
  const failing = { statusCheckRollup: { state: "FAILURE" } };
  const blocked = { mergeStateStatus: "BLOCKED" };
  const review = { ...blocked, reviewDecision: "REVIEW_REQUIRED" };
  const changes = { ...blocked, reviewDecision: "CHANGES_REQUESTED" };
  const theirs = { viewerDidAuthor: false };

  expect(pullStatus(pull())).toBe("ready");
  expect(pullStatus(pull({ statusCheckRollup: null }))).toBe("ready");
  expect(pullStatus(pull({ ...failing, mergeable: "CONFLICTING" }))).toBe(
    "conflicts",
  );
  // It can be merged when the failing check isn't a required one, but look first.
  expect(pullStatus(pull(failing))).toBe("failing");
  expect(pullStatus(pull({ ...failing, ...theirs }))).toBe("failing");
  expect(pullStatus(pull(changes))).toBe("changes");
  expect(pullStatus(pull({ ...review, ...theirs }))).toBe("review");
  expect(pullStatus(pull({ mergeStateStatus: "BEHIND" }))).toBe("update");
});

test("a pull request with checks still running says so", () => {
  const running = {
    mergeStateStatus: "BLOCKED",
    statusCheckRollup: { state: "PENDING" },
  };
  const theirs = { ...running, viewerDidAuthor: false };
  const changes = { reviewDecision: "CHANGES_REQUESTED" };
  expect(pullStatus(pull(running))).toBe("running");
  // Whoever's turn it is next.
  expect(pullStatus(pull({ ...theirs, ...changes }))).toBe("running");
  expect(
    pullStatus(pull({ ...theirs, reviewDecision: "REVIEW_REQUIRED" })),
  ).toBe("running");
  // There's no need to wait for the checks before starting on these.
  expect(pullStatus(pull({ ...running, ...changes }))).toBe("changes");
});

test("a pull request isn't listed while it's a draft, or waiting for something else", () => {
  const theirs = { viewerDidAuthor: false };
  for (const more of [
    { isDraft: true, statusCheckRollup: { state: "FAILURE" } },
    { mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" },
    { ...theirs, reviewDecision: "CHANGES_REQUESTED" },
    // By some other rule of the repo's.
    { mergeStateStatus: "BLOCKED" },
    // GitHub hasn't worked it out yet.
    { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" },
  ]) {
    expect(pullStatus(pull(more))).toBeNull();
  }
});

test("pull requests and the newest commit are only for repos that the login can push to", () => {
  const repo = (viewerPermission: string) => ({
    viewerPermission,
    pullRequests: {
      totalCount: 2,
      nodes: [pull({ number: 7 }), pull({ number: 8, isDraft: true })],
    },
    defaultBranchRef: { name: "trunk", target: { oid: "def" } },
  });
  const data = { r0: repo("WRITE"), r1: repo("READ") };
  expect(readReply(["o/ours", "o/theirs"], { data })).toEqual({
    "o/ours": {
      openPRs: 2,
      pulls: [{ number: 7, title: "Try it", status: "ready" }],
      checks: null,
      newest: { branch: "trunk", commit: "def" },
    },
    "o/theirs": { openPRs: 2, pulls: [], checks: null },
  });
});

test("GitHub isn't asked anything when no repo is on it", async () => {
  expect((await fetchGitHub([])).repos).toEqual({});
});
