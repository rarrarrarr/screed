import type { GitHub, GitHubRepo, PullRequest } from "../types";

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
      viewerPermission
      pullRequests(states: OPEN, first: 20, orderBy: { field: UPDATED_AT, direction: DESC }) {
        totalCount
        nodes {
          number title isDraft viewerDidAuthor mergeable mergeStateStatus reviewDecision
          statusCheckRollup { state }
        }
      }
      defaultBranchRef { name target { oid ... on Commit { statusCheckRollup { state } } } }
    }`;
  });
  return `query { ${repos.join("\n")} }`;
}

type PullReply = {
  number: number;
  title: string;
  isDraft: boolean;
  viewerDidAuthor: boolean;
  mergeable: string;
  mergeStateStatus: string;
  reviewDecision: string | null;
  statusCheckRollup: { state: string } | null;
};

type Reply = {
  data?: Record<
    string,
    {
      viewerPermission: string | null;
      pullRequests: { totalCount: number; nodes: PullReply[] };
      defaultBranchRef: {
        name: string;
        target: { oid: string; statusCheckRollup?: { state: string } | null };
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

/** In other repos, such as a clone of someone's project, they're not ours to merge. */
const CAN_PUSH = ["ADMIN", "MAINTAIN", "WRITE"];

/** Null for a draft, or if it's someone else's turn. */
export function pullStatus(pull: PullReply): PullRequest["status"] | null {
  if (pull.isDraft) return null;
  if (pull.mergeable === "CONFLICTING") return "conflicts";
  const state = pull.statusCheckRollup?.state;
  const checks = state ? CHECKS[state] : undefined;
  if (checks === "failing") return "failing";
  const changes = pull.reviewDecision === "CHANGES_REQUESTED";
  if (changes && pull.viewerDidAuthor) return "changes";
  if (checks === "running") return "running";
  if (changes) return null;
  if (pull.reviewDecision === "REVIEW_REQUIRED")
    return pull.viewerDidAuthor ? null : "review";
  if (pull.mergeStateStatus === "BEHIND") return "update";
  // GitHub works this out only when asked, so it can be UNKNOWN until the next refresh.
  return ["CLEAN", "HAS_HOOKS"].includes(pull.mergeStateStatus)
    ? "ready"
    : null;
}

/** Repos that GitHub couldn't find, or that the login can't see, are left out. */
export function readReply(names: string[], reply: Reply): GitHub["repos"] {
  const repos: GitHub["repos"] = {};
  names.forEach((name, i) => {
    const repo = reply.data?.[`r${i}`];
    if (!repo) return;
    const newest = repo.defaultBranchRef;
    const state = newest?.target.statusCheckRollup?.state;
    const canPush = CAN_PUSH.includes(repo.viewerPermission ?? "");
    repos[name] = {
      openPRs: repo.pullRequests.totalCount,
      pulls: canPush
        ? repo.pullRequests.nodes.flatMap((pull) => {
            const status = pullStatus(pull);
            return status
              ? [{ number: pull.number, title: pull.title, status }]
              : [];
          })
        : [],
      checks: (state && CHECKS[state]) || null,
      ...(canPush && newest
        ? { newest: { branch: newest.name, commit: newest.target.oid } }
        : {}),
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
