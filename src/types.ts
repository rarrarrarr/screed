export type Repo = {
  name: string;
  branch: string;
  /** Changed and untracked entries, as `git status` lists them. */
  changes: number;
  /** Both are 0 when the branch has no upstream. */
  ahead: number;
  behind: number;
  /** When GitHub's newest commit on the default branch isn't in the one here. */
  pullNeeded: boolean;
  /** Null in a repo with no commits yet. */
  lastCommit: { time: number; subject: string } | null;
  /** "owner/name", or null if the remote isn't on GitHub. */
  gitHubName: string | null;
};

export type Repos = {
  /** When the check began. */
  checkedAt: number;
  ok: Repo[];
  /** Names of repos where git itself failed, or took too long. */
  failed: string[];
};

/** An open pull request that needs something, or whose checks are still running. */
export type PullRequest = {
  number: number;
  title: string;
  /** "update" is when its branch must catch up with the default one before merging. */
  status:
    | "conflicts"
    | "failing"
    | "changes"
    | "review"
    | "update"
    | "ready"
    | "running";
};

export type GitHubRepo = {
  /** All of them, including those with nothing to show in `pulls`. */
  openPRs: number;
  /** Always empty for a repo that the login can't push to. */
  pulls: PullRequest[];
  /** For the newest commit on the default branch. Null if it has no checks. */
  checks: "passing" | "failing" | "running" | null;
  /**
   * The default branch, and its newest commit. Missing for a repo that the login can't push
   * to, because someone else's project nearly always has newer commits.
   */
  newest?: { branch: string; commit: string };
};

export type GitHub = {
  fetchedAt: number;
  /** By "owner/name". Repos that couldn't be read are missing. */
  repos: Record<string, GitHubRepo>;
};

/** Times are in milliseconds since 1970, like Date.now(). */
export type Weather = {
  /** Who to credit on screen. */
  source: string;
  fetchedAt: number;
  summary: string;
  tempF: number;
  feelsLikeF: number;
  windMph: number;
  highF: number;
  lowF: number;
  sunrise: number;
  sunset: number;
  hours: { time: number; tempF: number; precipPercent: number }[];
};

/** In megabits per second. */
export type Network = { downMbps: number; upMbps: number };

export type PcStats = {
  cpuPercent: number;
  /** The busiest part of any GPU, as in Task Manager. Null if it can't be read. */
  gpuPercent: number | null;
  ramUsedGB: number;
  ramTotalGB: number;
  disk: string;
  diskFreeGB: number;
  diskTotalGB: number;
  /** Null if it can't be read. */
  network: Network | null;
  uptimeSeconds: number;
};

/**
 * Averages for the 10 minutes that start at `time`. CPU and RAM are in percent, and the
 * network in megabits per second, or null if there are no readings of it.
 */
export type PcSample = {
  time: number;
  cpu: number;
  ram: number;
  down: number | null;
  up: number | null;
};

/** The video on the TV. The page there makes its player match this. */
export type Video = {
  /** YouTube's ID. */
  id: string;
  /** Goes up with each video played, so that the same one can play again. */
  play: number;
  /** Goes up with each jump to another position. */
  seeks: number;
  /** In seconds: where to start or jump to, and then the last that the page reported. */
  position: number;
  paused: boolean;
  /** From 0 to 100. */
  volume: number;
  /** Empty until the page reports it. */
  title: string;
  /** `blocked` is when its owner doesn't let it play in other pages. */
  problem: "blocked" | "failed" | null;
};

/** The whole screen state, sent on connect and again after every refresh. */
export type State = {
  /** Each is null until its first refresh succeeds. */
  repos: Repos | null;
  gitHub: GitHub | null;
  weather: Weather | null;
  /** False when WEATHER_LOCATION is not set, so no weather is coming. */
  weatherSetUp: boolean;
  pc: PcStats | null;
  /** The last 24 hours, oldest first. Empty at first, or if the file can't be used. */
  pcHistory: PcSample[];
  /** Null when there's nothing playing. */
  video: Video | null;
  /** True only for the one page that should play the video. */
  isPlayer: boolean;
};
