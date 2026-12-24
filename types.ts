export type Repo = {
  name: string;
  branch: string;
  /** Changed and untracked entries, as `git status` lists them. */
  changes: number;
  /** Both are 0 when the branch has no upstream. */
  ahead: number;
  behind: number;
};

export type Repos = {
  ok: Repo[];
  /** Names of repos where git itself failed. */
  failed: string[];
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

export type PcStats = {
  cpuPercent: number;
  ramUsedGB: number;
  ramTotalGB: number;
  disk: string;
  diskFreeGB: number;
  diskTotalGB: number;
};

/** The whole screen state, sent on connect and again after every refresh. */
export type State = {
  /** Each is null until its first refresh succeeds. */
  repos: Repos | null;
  weather: Weather | null;
  /** False when WEATHER_LOCATION is not set, so no weather is coming. */
  weatherSetUp: boolean;
  pc: PcStats | null;
};
