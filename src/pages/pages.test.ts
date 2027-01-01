// Opens the real pages in a hidden browser, with made-up data in place of the
// server's. Needs Chrome, Edge or another browser based on Chromium.
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import glance from "./glance.html";
import type { PullRequest, Repo, Repos, State, Video, Weather } from "../types";
import wall from "./wall.html";

// Starting a browser can take a few seconds on a busy PC.
setDefaultTimeout(30_000);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let state: State;
let socket: Bun.ServerWebSocket;
/** What the page has sent. */
let received: { type: string; [key: string]: unknown }[] = [];
/** Whether the server accepts connections but sends nothing. */
let silent = false;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0, // any free port
  development: false,
  routes: {
    "/": glance,
    "/wall": wall,
    "/ws": (req, server) =>
      server.upgrade(req) ? undefined : new Response("", { status: 426 }),
  },
  websocket: {
    open(ws) {
      socket = ws;
      if (!silent) ws.send(JSON.stringify(state));
    },
    message: (_, data) => void received.push(JSON.parse(String(data))),
  },
});

let view: Bun.WebView;

beforeAll(async () => {
  view = new Bun.WebView({
    // Without `url: false`, Bun may open its tabs in a browser that's in use.
    backend: { type: "chrome", url: false },
  });
  // Resizing fails until the tab has opened a page.
  await view.navigate("about:blank");
});

afterAll(async () => {
  view?.close();
  await server.stop(true);
});

/** Runs `fn` in the page. It can use only its arguments and what's in the page. */
const inPage = <Args extends unknown[], Result>(
  fn: (...args: Args) => Result,
  ...args: Args
) => view.evaluate<Awaited<Result>>(`(${fn})(...${JSON.stringify(args)})`);

/** Opens a screen, and waits until it has drawn `next`. */
async function show(path: "/" | "/wall", next: State, height = 1080) {
  state = next;
  // The size given to the constructor includes a window frame. This one doesn't.
  await view.resize(1920, height);
  await view.navigate(new URL(path, server.url).href);
  await inPage(async () => {
    const drawn = () =>
      document.querySelector("#repo-totals:not(:empty), .quiet-label");
    while (!drawn()) await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

/** The text of every element that matches, as it's written in the page. */
const texts = (selector: string) =>
  inPage(
    (selector) =>
      [...document.querySelectorAll(selector)].map((e) => e.textContent),
    selector,
  );

const isHidden = (selector: string) =>
  inPage((s) => document.querySelector<HTMLElement>(s)!.hidden, selector);

/** Sets the page's clock to a time and date that take up a lot of room. */
async function showWidestTime() {
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args: [] | [number]) {
      super(...((args.length ? args : [2026, 11, 30, 12, 58]) as [number]));
    }
  } as DateConstructor;
  const time = document.querySelector("#time")!;
  while (time.textContent !== "12:58") {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Lists text that is cut off, overlaps other text or leaves its panel. */
const layoutProblems = () =>
  inPage(() => {
    // Without Segoe UI, as on GitHub, Linux could pick a much wider font.
    document.body.style.fontFamily = '"Segoe UI", Arial';
    const problems: string[] = [];
    // These may end in "…" when they're too long.
    const mayShorten = ".name, .branch, .subject, .pull-status, #playing";

    // They're in a row, so one that's lower has text above it that wrapped.
    const playing = document.querySelector("#playing");
    if (playing && playing.scrollHeight > playing.clientHeight + 1) {
      problems.push("the video's title is cut off at the bottom");
    }

    const tops = [...document.querySelectorAll(".chart")].map((chart) =>
      Math.round(chart.getBoundingClientRect().top),
    );
    if (new Set(tops).size > 1) problems.push(`charts out of line: ${tops}`);

    for (const panel of document.querySelectorAll(".panel")) {
      const outer = panel.getBoundingClientRect();
      if (outer.bottom > innerHeight + 1 || outer.right > innerWidth + 1) {
        problems.push(`${panel.className} leaves the screen`);
      }
      const leaves = [...panel.querySelectorAll<HTMLElement>("*")]
        .filter((e) => e.childElementCount === 0 && e.textContent.trim())
        .map((e) => ({
          e,
          text: e.textContent,
          box: e.getBoundingClientRect(),
        }))
        .filter(({ box }) => box.width > 0 && box.height > 0);

      leaves.forEach(({ e, text, box }, i) => {
        if (
          box.left < outer.left - 1 ||
          box.right > outer.right + 1 ||
          box.top < outer.top - 1 ||
          box.bottom > outer.bottom + 1
        ) {
          problems.push(`"${text}" leaves its panel`);
        }
        if (!e.matches(mayShorten) && e.scrollWidth > e.clientWidth + 1) {
          problems.push(`"${text}" is cut off`);
        }
        for (const other of leaves.slice(i + 1)) {
          const across =
            Math.min(box.right, other.box.right) -
            Math.max(box.left, other.box.left);
          const down =
            Math.min(box.bottom, other.box.bottom) -
            Math.max(box.top, other.box.top);
          if (across > 1 && down > 1) {
            problems.push(`"${text}" overlaps "${other.text}"`);
          }
        }
      });
    }
    return problems;
  });

const repo = (name: string, more: Partial<Repo> = {}): Repo => ({
  name,
  branch: "main",
  changes: 0,
  ahead: 0,
  behind: 0,
  pullNeeded: false,
  lastCommit: { time: Date.now() - 2 * HOUR, subject: `Work on ${name}` },
  gitHubName: `someone/${name}`,
  ...more,
});

const repos = (ok: Repo[], failed: string[] = []): Repos => ({
  ok,
  failed,
  checkedAt: Date.now(),
});

const pull = (
  number: number,
  status: PullRequest["status"],
  title = `Change ${number}`,
): PullRequest => ({ number, title, status });

const weather = (more: Partial<Weather> = {}): Weather => ({
  source: "Example Weather",
  fetchedAt: Date.now(),
  summary: "Light rain",
  tempF: 41.6,
  feelsLikeF: 35.2,
  windMph: 12.4,
  highF: 48.1,
  lowF: 29.7,
  sunrise: Date.now() - 5 * HOUR,
  sunset: Date.now() + 5 * HOUR,
  // The first one has passed, so the page should leave it out.
  hours: Array.from({ length: 24 }, (_, i) => ({
    time: Date.now() - 30 * MINUTE + i * HOUR,
    tempF: 100 + i,
    precipPercent: i,
  })),
  ...more,
});

const makeState = (more: Partial<State> = {}): State => ({
  repos: repos([repo("alpha")]),
  gitHub: { fetchedAt: Date.now(), repos: {} },
  weather: weather(),
  weatherSetUp: true,
  pc: {
    cpuPercent: 28.6,
    gpuPercent: 6.7,
    ramUsedGB: 13.21,
    ramTotalGB: 15.8,
    disk: "C:",
    diskFreeGB: 353.7,
    diskTotalGB: 931.5,
    network: { downMbps: 12.34, upMbps: 0.3404 },
    uptimeSeconds: (3 * DAY + 4 * HOUR + 12 * MINUTE) / 1000,
  },
  pcHistory: [],
  video: null,
  isPlayer: false,
  ...more,
});

/**
 * Long names and big numbers. Every active repo has something of everything, and
 * so does one in three of the quiet ones.
 */
const crowdedState = (active: number, quiet: number) => {
  const ok = Array.from({ length: active + quiet }, (_, i) => {
    const busy = i < active || i % 3 === 0;
    return repo(`a-repo-with-quite-a-long-name-${i}`, {
      branch: `feature/a-branch-with-an-even-longer-name-${i}`,
      changes: busy ? 1234 : 0,
      ahead: busy ? 12 : 0,
      behind: busy ? 345 : 0,
      pullNeeded: busy,
      lastCommit: {
        time: Date.now() - (i < active ? 13 : 30) * DAY,
        subject: `${"Explain a change at length ".repeat(8)}${"x".repeat(200)}`,
      },
      gitHubName: busy ? `someone/${i}` : null,
    });
  });
  return makeState({
    repos: {
      ok,
      failed: ["a-repo-that-git-could-not-read"],
      checkedAt: Date.now() - HOUR,
    },
    gitHub: {
      fetchedAt: Date.now() - HOUR,
      repos: Object.fromEntries(
        ok.map((_, i) => [
          `someone/${i}`,
          {
            openPRs: 12,
            pulls: Array.from({ length: 12 }, (_, n) =>
              pull(12345 + n, "changes", "A long title ".repeat(20)),
            ),
            checks: "failing" as const,
          },
        ]),
      ),
    },
    weather: weather({
      fetchedAt: Date.now() - HOUR,
      summary: "Thunderstorm, hail",
      tempF: -18,
      feelsLikeF: -31,
      windMph: 104,
      highF: 101,
      lowF: -22,
    }),
    pc: {
      cpuPercent: 100,
      gpuPercent: 100,
      ramUsedGB: 127.9,
      ramTotalGB: 128,
      disk: "C:",
      diskFreeGB: 12345,
      diskTotalGB: 20000,
      network: { downMbps: 999, upMbps: 0.999 },
      uptimeSeconds: (365 * DAY + 23 * HOUR) / 1000,
    },
    pcHistory: [
      { time: Date.now() - HOUR, cpu: 100, ram: 100, down: 999, up: 0.999 },
    ],
  });
};

describe("Glance", () => {
  test("shows the weather and leaves out hours that have passed", async () => {
    await show("/", makeState());
    expect(await texts("#temp, #summary, #range")).toEqual([
      "42°",
      "Light rain",
      "High 48° · Low 30°",
    ]);
    expect(await texts(".details > :nth-child(-n + 2)")).toEqual([
      "Feels like 35°",
      "Wind 12 mph",
    ]);
    expect(await texts(".hour-temp")).toEqual(
      Array.from({ length: 10 }, (_, i) => `${101 + i}°`),
    );
    expect(await texts("#weather-source")).toEqual([
      "Weather data by Example Weather",
    ]);
  });

  test("marks an old forecast", async () => {
    await show("/", makeState());
    expect(await texts("#weather-age.attention")).toEqual([]);

    const old = weather({ fetchedAt: Date.now() - 36 * MINUTE });
    await show("/", makeState({ weather: old }));
    expect(await texts("#weather-age.attention")).toEqual([
      expect.stringMatching(/^Old forecast, from \d+:\d\d\s[AP]M$/),
    ]);
  });

  test("says when no location is set", async () => {
    await show("/", makeState({ weather: null, weatherSetUp: false }));
    expect(await texts("#summary")).toEqual(["Set WEATHER_LOCATION"]);
  });

  test("shows PC stats", async () => {
    await show("/", makeState());
    expect(await texts(".stat b")).toEqual([
      "29%",
      "13.2 / 16 GB",
      "12 Mbps",
      "340 Kbps",
    ]);
    expect(await texts(".more-stats b")).toEqual([
      "7%",
      "354 GB free",
      "3d 4h",
    ]);
  });

  test("shows a dash for PC stats that can't be read", async () => {
    const pc = { ...makeState().pc!, gpuPercent: null, network: null };
    await show("/", makeState({ pc }));
    expect(await texts("#gpu, #down, #up")).toEqual(["–", "–", "–"]);
  });

  test("draws the network up to its busiest 10 minutes, and says how much that is", async () => {
    const sample = { cpu: 50, ram: 80 };
    const pcHistory = [
      // From before the network was recorded.
      { ...sample, time: Date.now() - 12 * HOUR, down: null, up: null },
      { ...sample, time: Date.now() - 6 * HOUR, down: 87.2, up: 0 },
      { ...sample, time: Date.now() - 3 * HOUR, down: 43.6, up: 0 },
    ];
    await show("/", makeState({ pcHistory }));
    expect(await texts("#down-top, #up-top")).toEqual([
      "peak avg 87 Mbps",
      "now",
    ]);
    const heights = await inPage(() =>
      [
        ...document
          .querySelector("#down-chart")!
          .getAttribute("d")!
          .matchAll(/v(-?[\d.]+)h/g),
      ].map((match) => Math.abs(Number(match[1]))),
    );
    expect(heights).toEqual([0, 100, 50]);
  });

  test("draws the PC history to scale, with a gap for missing times", async () => {
    // Nothing between 18 and 6 hours ago.
    const pcHistory = Array.from({ length: 144 }, (_, i) => ({
      time: Date.now() - (144 - i) * 10 * MINUTE,
      cpu: 50,
      ram: 80,
      down: null,
      up: null,
    })).filter((_, i) => i < 36 || i >= 108);
    await show("/", makeState({ pcHistory }));

    /** Whether the chart is filled in at each hour, at this height in percent. */
    const filled = (id: string, percent: number) =>
      inPage(
        (id, percent) => {
          const chart = document.querySelector<SVGPathElement>(id)!;
          return [21, 12, 3].map((hoursAgo) =>
            chart.isPointInFill(
              new DOMPoint(144 - hoursAgo * 6 + 0.5, 100 - percent),
            ),
          );
        },
        id,
        percent,
      );
    expect(await filled("#cpu-chart", 45)).toEqual([true, false, true]);
    expect(await filled("#cpu-chart", 55)).toEqual([false, false, false]);
    expect(await filled("#ram-chart", 75)).toEqual([true, false, true]);
    expect(await filled("#ram-chart", 85)).toEqual([false, false, false]);
  });

  test("lists repos that need attention first", async () => {
    const ok = [
      repo("clean-b"),
      repo("clean-a", { branch: "try-it", behind: 2 }),
      repo("unpushed", { ahead: 3 }),
      repo("few", { changes: 1 }),
      repo("many", { changes: 20, branch: "big-idea" }),
    ];
    await show("/", makeState({ repos: repos(ok, ["broken"]) }));
    expect(await texts("#repo-totals")).toEqual([
      "6 total · 2 changed · 1 ahead",
    ]);
    expect(await texts(".repo")).toEqual([
      "brokencan't read",
      "manybig-idea20",
      "fewmain1",
      "unpushedmain↑3",
    ]);
    expect(await texts(".clean-repo")).toEqual(["clean-atry-it ↓2", "clean-b"]);
    expect(await texts(".divider")).toEqual(["Clean"]);
  });

  test("lists pull requests, most pressing first", async () => {
    const ok = [repo("alpha", { changes: 1 }), repo("beta")];
    const gitHub = {
      fetchedAt: Date.now(),
      repos: {
        "someone/alpha": {
          openPRs: 9,
          pulls: [
            pull(12, "running"),
            pull(11, "running"),
            pull(10, "running"),
            pull(9, "ready"),
            pull(8, "ready"),
            pull(7, "update"),
            pull(6, "review"),
            pull(5, "changes"),
          ],
          checks: null,
        },
        "someone/beta": {
          openPRs: 2,
          pulls: [pull(4, "failing", "Use <b>bold</b>"), pull(3, "conflicts")],
          checks: null,
        },
      },
    };
    await show("/", makeState({ repos: repos(ok), gitHub }));
    expect(await texts(".divider")).toEqual([
      "Pull requests · 2 more",
      "Changed, ahead or behind",
      "Clean",
    ]);
    expect(await texts(".pull")).toEqual([
      "beta#3 Change 3has conflicts",
      "beta#4 Use <b>bold</b>checks failing",
      "alpha#5 Change 5changes requested",
      "alpha#6 Change 6needs review",
      "alpha#7 Change 7needs updating",
      "alpha#8 Change 8ready to merge",
      "alpha#9 Change 9ready to merge",
      "alpha#10 Change 10checks running",
    ]);
    expect(await texts(".pull b")).toEqual([]);
  });

  test("shows pull requests whose checks are running, below the others", async () => {
    const pulls = [pull(1, "running"), pull(2, "ready")];
    const gitHub = {
      fetchedAt: Date.now(),
      repos: { "someone/alpha": { openPRs: 2, pulls, checks: null } },
    };
    await show("/", makeState({ gitHub }));
    expect(await texts(".pull")).toEqual([
      "alpha#2 Change 2ready to merge",
      "alpha#1 Change 1checks running",
    ]);

    gitHub.repos["someone/alpha"].pulls = [pull(1, "running")];
    await show("/wall", makeState({ gitHub }));
    expect(await texts(".card .pull")).toEqual(["#1 checks running"]);
  });

  test("lists a repo that needs a pull, even with no changes", async () => {
    const ok = [
      repo("clean"),
      repo("behind", { pullNeeded: true, behind: 2 }),
      repo("changed", { pullNeeded: true, changes: 1 }),
    ];
    await show("/", makeState({ repos: repos(ok) }));
    expect(await texts(".repo")).toEqual([
      "changedmainpull needed1",
      "behindmain↓2pull needed",
    ]);
    expect(await texts(".clean-repo")).toEqual(["clean"]);

    const quiet = { time: Date.now() - 15 * DAY, subject: "Long ago" };
    ok[2]!.lastCommit = quiet;
    await show("/wall", makeState({ repos: repos(ok) }));
    expect(await texts(".card .head")).toEqual(["behindpull needed", "clean"]);
    expect(await texts(".quiet-repo")).toEqual(["changed1 changepull needed"]);
  });

  test("marks old GitHub data, even with no pull requests to show", async () => {
    await show("/", makeState());
    expect(await texts(".divider")).toEqual(["Clean"]);

    const gitHub = { fetchedAt: Date.now() - 8 * MINUTE, repos: {} };
    await show("/", makeState({ gitHub }));
    expect(await texts(".divider .attention")).toEqual([
      expect.stringMatching(/^Old GitHub data, from \d+:\d\d\s[AP]M$/),
    ]);
  });
});

test.each([
  ["/", "#repo-totals.attention"],
  ["/wall", "#repos-old:not([hidden])"],
] as const)(
  "%s marks old repo data, even with no news",
  async (path, label) => {
    await show(path, makeState());
    expect(await texts(label)).toEqual([]);

    // The page's own clock notices, with nothing new from the server.
    const later = (ms: number) =>
      inPage(async (ms) => {
        const RealDate = Date;
        const time = RealDate.now() + ms;
        RealDate.now = () => time;
        window.Date = class extends RealDate {
          constructor(...args: [] | [number]) {
            super(args[0] ?? time);
          }
        } as DateConstructor;
        await new Promise((resolve) => setTimeout(resolve, 1_100));
        window.Date = RealDate;
      }, ms);
    silent = true;
    try {
      await later(3 * MINUTE);
    } finally {
      silent = false;
    }
    expect(await texts(label)).toEqual([
      expect.stringMatching(/^Old repo data, from \d+:\d\d\s[AP]M$/),
    ]);

    // A new check takes the label away again.
    await show(path, makeState());
    expect(await texts(label)).toEqual([]);
  },
);

describe("Dev wall", () => {
  test("gives active repos a card and lists the others", async () => {
    const quiet = { time: Date.now() - 15 * DAY, subject: "Long ago" };
    const ok = [
      repo("quiet", { lastCommit: quiet, changes: 2 }),
      repo("older"),
      repo("newest", {
        branch: "big-idea",
        changes: 1,
        ahead: 3,
        lastCommit: { time: Date.now() - 5 * MINUTE, subject: "Try it" },
      }),
    ];
    await show(
      "/wall",
      makeState({
        repos: repos(ok, ["broken"]),
        gitHub: {
          fetchedAt: Date.now(),
          repos: {
            "someone/newest": { openPRs: 1, pulls: [], checks: "failing" },
            "someone/older": { openPRs: 0, pulls: [], checks: "passing" },
          },
        },
      }),
    );
    expect(await texts(".card .name")).toEqual(["newest", "older"]);
    expect(await texts(".card.changed .row, .card.changed .subject")).toEqual([
      "big-idea↑31 change",
      "Try it",
      "5m ago1 PR✗ failing",
    ]);
    expect(await texts(".card:not(.changed) .foot")).toEqual([
      "2h ago✓ passing",
    ]);
    expect(await texts(".quiet-repo")).toEqual([
      "brokencan't read",
      "quiet2 changes",
    ]);
  });

  test("shows the most pressing pull request of each repo", async () => {
    const quiet = { time: Date.now() - 15 * DAY, subject: "Long ago" };
    const ok = [repo("active"), repo("quiet", { lastCommit: quiet })];
    const gitHub = {
      fetchedAt: Date.now(),
      repos: {
        "someone/active": {
          openPRs: 3,
          pulls: [pull(7, "ready"), pull(8, "failing")],
          checks: "passing" as const,
        },
        "someone/quiet": {
          openPRs: 1,
          pulls: [pull(2, "ready")],
          checks: null,
        },
      },
    };
    await show("/wall", makeState({ repos: repos(ok), gitHub }));
    expect(await texts(".card .pull")).toEqual(["#8 checks failing+1"]);
    expect(await texts(".card .foot")).toEqual(["2h ago3 PRs✓ passing"]);
    expect(await texts(".quiet-repo")).toEqual(["quiet#2 ready to merge"]);
  });

  test("shows HTML in a commit message as text", async () => {
    const subject = `Use <b>bold</b> <img src="x"> & more`;
    const ok = [repo("alpha", { lastCommit: { time: Date.now(), subject } })];
    await show("/wall", makeState({ repos: repos(ok) }));
    expect(await texts(".subject")).toEqual([subject]);
    expect(await texts(".card b, .card img")).toEqual([]);
  });

  test("marks old GitHub data and an old forecast", async () => {
    await show("/wall", makeState());
    expect(await texts("#github-age.attention")).toEqual([]);
    expect(await isHidden("#weather-old")).toBe(true);

    await show(
      "/wall",
      makeState({
        gitHub: { fetchedAt: Date.now() - 8 * MINUTE, repos: {} },
        weather: weather({ fetchedAt: Date.now() - 36 * MINUTE }),
      }),
    );
    expect(await texts("#github-age.attention")).toEqual([
      expect.stringMatching(/^Old GitHub data, from \d+:\d\d\s[AP]M$/),
    ]);
    expect(await isHidden("#weather-old")).toBe(false);
    expect(await texts("#weather-old")).toEqual([
      expect.stringMatching(/^Old forecast, from \d+:\d\d\s[AP]M$/),
    ]);
  });
});

describe("a video on Glance", () => {
  const video = (more: Partial<Video> = {}): Video => ({
    id: "abc",
    play: 1,
    seeks: 0,
    position: 71,
    paused: false,
    volume: 50,
    title: "",
    problem: null,
    ...more,
  });

  /** Stands in for YouTube's player, and keeps a list of what it's told. */
  const fakeYouTube = () => {
    const calls: string[] = [];
    const page = window as unknown as Record<string, unknown>;
    page.calls = calls;
    page.YT = {
      Player: class {
        constructor(
          id: string,
          { events }: { events: Record<string, (event?: object) => void> },
        ) {
          const frame = document.createElement("iframe");
          document.getElementById(id)!.replaceWith(frame);
          page.events = events;
          setTimeout(() => events.onReady!());
          const note =
            (name: string) =>
            (...args: unknown[]) =>
              void calls.push(
                [name, ...args.map((a) => JSON.stringify(a))].join(" "),
              );
          for (const name of "loadVideoById cueVideoById playVideo pauseVideo stopVideo seekTo setVolume setOption".split(
            " ",
          )) {
            (this as Record<string, unknown>)[name] = note(name);
          }
        }
        getCurrentTime = () => 75;
        getDuration = () => 240;
        getVideoData = () => ({ title: "A song" });
      },
    };
  };
  /** What the player has been told since the last time. */
  const calls = () =>
    inPage(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return (window as unknown as { calls: string[] }).calls.splice(0);
    });
  const happens = (
    name: "onStateChange" | "onError" | "onApiChange",
    data?: number,
  ) =>
    inPage(
      (name, data) => {
        const { events } = window as unknown as {
          events: Record<string, (event: object) => void>;
        };
        events[name]!({ data });
      },
      name,
      data,
    );
  const update = (next: Partial<State>) =>
    void socket.send(JSON.stringify((state = { ...state, ...next })));
  const nextReport = async () => {
    while (!received.some(({ type }) => type === "report")) await Bun.sleep(5);
    return received.splice(0).find(({ type }) => type === "report");
  };
  /** Opens Glance as the TV's page, and starts a video. */
  async function play(first: Video, height?: number) {
    await show("/", makeState({ isPlayer: true }), height);
    await inPage(fakeYouTube);
    received = [];
    update({ video: first });
  }

  test("takes the place of the weather, until it ends", async () => {
    await play(video());
    expect(await calls()).toEqual([
      "setVolume 50",
      'loadVideoById {"videoId":"abc","startSeconds":71}',
    ]);
    const isShown = (selector: string) =>
      inPage(
        (s) => document.querySelector<HTMLElement>(s)!.offsetHeight > 0,
        selector,
      );
    expect(await isShown(".weather")).toBe(false);
    expect(await isShown("#video")).toBe(true);
    expect(await texts("#strip-weather, #strip-note")).toEqual([
      "42° Light rain",
      "Weather data by Example Weather",
    ]);

    update({ video: null });
    expect(await calls()).toEqual(["stopVideo"]);
    expect(await isShown(".weather")).toBe(true);
    expect(await isShown("#video")).toBe(false);
  });

  test("follows the server, and tells the player only what changed", async () => {
    await play(video());
    await calls();
    update({ video: video({ title: "A song", position: 80 }) });
    expect(await calls()).toEqual([]);
    update({ video: video({ paused: true }) });
    update({ video: video({ paused: true, volume: 20 }) });
    update({ video: video({ volume: 20, seeks: 1, position: 140 }) });
    expect(await calls()).toEqual([
      "pauseVideo",
      "setVolume 20",
      "seekTo 140 true",
      "playVideo",
    ]);
    // The same video again.
    update({ video: video({ volume: 20, play: 2, position: 0 }) });
    expect(await calls()).toEqual([
      'loadVideoById {"videoId":"abc","startSeconds":0}',
    ]);
  });

  test("turns captions off for every video", async () => {
    await play(video());
    await calls();
    await happens("onApiChange");
    expect(await calls()).toEqual(['setOption "captions" "track" {}']);
    update({ video: video({ id: "def", play: 2 }) });
    await calls();
    await happens("onApiChange");
    expect(await calls()).toEqual(['setOption "captions" "track" {}']);
  });

  test("stays paused if the page loads again", async () => {
    await play(video({ paused: true }));
    expect(await calls()).toContain(
      'cueVideoById {"videoId":"abc","startSeconds":71}',
    );
  });

  test("reports what the player does", async () => {
    await play(video({ play: 7 }));
    await calls();
    await happens("onStateChange", 1);
    expect(await nextReport()).toEqual({
      type: "report",
      play: 7,
      status: "playing",
      position: 75,
      duration: 240,
      title: "A song",
    });
    await happens("onStateChange", 0);
    expect(await nextReport()).toMatchObject({ status: "ended" });
    await happens("onError", 150);
    expect(await nextReport()).toMatchObject({ status: "blocked" });
    await happens("onError", 5);
    expect(await nextReport()).toMatchObject({ status: "failed" });
  });

  test("only shows the title on other screens", async () => {
    await show("/", makeState({ video: video({ title: "A song" }) }));
    expect(await texts("#playing")).toEqual(["On the TV: A song"]);
    expect(await isHidden("#video")).toBe(true);
    expect(await inPage(() => document.querySelector("iframe"))).toBeNull();
    // It didn't ask YouTube for anything.
    expect(await inPage(() => document.scripts.length)).toBe(1);
  });

  test("says hello once per connection", async () => {
    received = [];
    await show("/", makeState());
    socket.send(JSON.stringify(state));
    await Bun.sleep(100);
    expect(received).toEqual([{ type: "ready" }]);
  });

  test.each([1080, 940])(
    "fits a window 1920 wide and %i high",
    async (height) => {
      const title = "A very long title of a music video ".repeat(6);
      const crowded = crowdedState(8, 4);
      // At the widest time, or this would pass or fail depending on when it runs.
      // The browser works it out, as its time zone isn't the tests' one.
      crowded.weather!.fetchedAt = await inPage(
        (day) => new Date(Date.now() - day).setHours(12, 58),
        DAY,
      );
      for (const isPlayer of [true, false]) {
        for (const problem of [null, "blocked", "failed"] as const) {
          await show("/", { ...crowded, isPlayer }, height);
          await inPage(fakeYouTube);
          await inPage(showWidestTime);
          update({ video: video({ title, problem }) });
          await Bun.sleep(100);
          expect(await layoutProblems()).toEqual([]);
        }
      }
    },
  );
});

describe.each(["/", "/wall"] as const)("%s", (path) => {
  /** Waits for the warning to show or go away, and returns its text. */
  const waitForProblem = (hidden: boolean) =>
    inPage(async (hidden) => {
      const problem = document.querySelector<HTMLElement>("#problem")!;
      while (problem.hidden !== hidden) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return problem.textContent;
    }, hidden);

  /** Moves the page's clock ahead, to save waiting. */
  const skip = (ms: number) =>
    inPage((ms) => {
      const now = Date.now;
      Date.now = () => now() + ms;
    }, ms);

  test("says so when it loses the server, and recovers", async () => {
    await show(path, makeState());
    expect(await isHidden("#problem")).toBe(true);

    socket.close();
    expect(await waitForProblem(false)).toStartWith("Reconnecting");
    await waitForProblem(true);
  });

  test("says so when updates stop but the connection stays open", async () => {
    await show(path, makeState());
    const first = socket;
    silent = true;
    try {
      await skip(10_000);
      await Bun.sleep(1_500); // long enough for the page to check
      expect(await isHidden("#problem")).toBe(true);

      await skip(11_000);
      expect(await waitForProblem(false)).toStartWith("Reconnecting");

      // Connecting again isn't enough. The warning stays until there's new data.
      while (socket === first) await Bun.sleep(10);
      await Bun.sleep(100);
      expect(await isHidden("#problem")).toBe(false);
      socket.send(JSON.stringify(state));
      await waitForProblem(true);
    } finally {
      silent = false;
    }
  });

  test.each([1080, 940])(
    "fits a window 1920 wide and %i high",
    async (height) => {
      for (const next of [
        makeState({ repos: repos([]) }),
        makeState(),
        crowdedState(7, 4), // the most cards in 2 rows
        crowdedState(8, 4),
        // With the totals, which the label for old data replaces on Glance.
        { ...crowdedState(8, 4), repos: repos(crowdedState(8, 4).repos!.ok) },
        // More long names than this don't fit under 14 cards on Dev wall.
        crowdedState(14, 6),
      ]) {
        await show(path, next, height);
        expect(await layoutProblems()).toEqual([]);
      }
    },
  );
});
