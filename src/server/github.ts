import type { GitHub, GitHubRepo } from "../types";

const TIMEOUT_MS = 20_000;

/** "owner/name" for a GitHub remote URL, or null for any other. */
export function gitHubName(remoteUrl: string): string | null {
  const match = remoteUrl
    .trim()
    .match(
      /^(?:https:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
    );
  return match ? `${match[1]}/${match[2]}` : null;
}

/** One read-only query for all the repos, however many there are. */
export function buildQuery(names: string[]) {
  const repos = names.map((full, i) => {
    const [owner, name] = full.split("/");
    return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
      pullRequests(states: OPEN) { totalCount }
      defaultBranchRef { target { ... on Commit { statusCheckRollup { state } } } }
    }`;
  });
  return `query { ${repos.join("\n")} }`;
}

type Reply = {
  data?: Record<
    string,
    {
      pullRequests: { totalCount: number };
      defaultBranchRef: {
        target: { statusCheckRollup?: { state: string } | null };
      } | null;
    } | null
  > | null;
};

const CHECKS: Record<string, GitHubRepo["checks"]> = {
  SUCCESS: "passing",
  FAILURE: "failing",
  ERROR: "failing",
  PENDING: "running",
  EXPECTED: "running",
};

/** Repos that GitHub couldn't find, or that the login can't see, are left out. */
export function readReply(names: string[], reply: Reply): GitHub["repos"] {
  const repos: GitHub["repos"] = {};
  names.forEach((name, i) => {
    const repo = reply.data?.[`r${i}`];
    if (!repo) return;
    const state = repo.defaultBranchRef?.target.statusCheckRollup?.state;
    repos[name] = {
      openPRs: repo.pullRequests.totalCount,
      checks: (state && CHECKS[state]) || null,
    };
  });
  return repos;
}

/**
 * Asks GitHub through the `gh` command, so its login is used and no token is
 * kept here. Throws if that fails, so the caller can keep the last answer.
 */
export async function fetchGitHub(names: string[]): Promise<GitHub> {
  if (names.length === 0) return { fetchedAt: Date.now(), repos: {} };

  const gh = Bun.spawn(
    ["gh", "api", "graphql", "-f", `query=${buildQuery(names)}`],
    {
      env: { ...process.env, GH_PROMPT_DISABLED: "1" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: TIMEOUT_MS,
    },
  );
  const [output, errors] = await Promise.all([
    new Response(gh.stdout).text(),
    new Response(gh.stderr).text(),
  ]);

  // One repo that can't be found makes gh fail, but the others are still in the
  // output. So go by the data, not the exit code.
  let reply: Reply = {};
  try {
    reply = JSON.parse(output);
  } catch {
    // Not JSON, so there's no data. The next line reports what gh said instead.
  }
  if (!reply.data) throw new Error(`gh: ${errors.trim() || "no answer"}`);
  return { fetchedAt: Date.now(), repos: readReply(names, reply) };
}
