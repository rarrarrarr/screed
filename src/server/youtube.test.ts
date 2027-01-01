// Uses the library's own queue and player, but never connects to YouTube.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { CLIENTS } from "yt-cast-receiver/dist/lib/Constants.js";
import type { PlayerState } from "yt-cast-receiver/dist/lib/Player.js";
import type { PlayerReport } from "../player-message";
import { createPlayer } from "./player";
import { createApp, GlanceReceiver, startYouTube } from "./youtube";

const PROBLEM_MS = 20;
const PLAYING = 1;
const PAUSED = 2;
const STOPPED = 4;

let player: ReturnType<typeof createPlayer>;
let receiver: GlanceReceiver;
let isOnTv: boolean;
/** What the pages were shown. Null is the clock. */
let shown: (string | null)[];
/** What the phones were told. */
let told: PlayerState[];

beforeEach(() => {
  shown = [];
  told = [];
  isOnTv = true;
  player = createPlayer(() => {
    const id = player.video?.id ?? null;
    if (shown.at(-1) !== id) shown.push(id);
  }, PROBLEM_MS);
  receiver = new GlanceReceiver(player, () => isOnTv);
  createApp("Test", receiver); // sets up the queue, without connecting
  receiver.on("state", ({ current }) => told.push(current));
});
afterEach(() => player.stop());

/** Casts these, as a phone does. Playing the last one would ask YouTube what's next. */
async function cast(ids: string[], index = 0) {
  const payload = {
    listId: "list",
    videoIds: ids.join(","),
    videoId: ids[index],
    currentIndex: String(index),
  };
  const message = { AID: 1, name: "setPlaylist", payload };
  await receiver.queue.updateByMessage(message, CLIENTS.YT);
  await receiver.play(receiver.queue.current!, 0);
}

const report = (more: Partial<PlayerReport> = {}) =>
  player.report({
    type: "report",
    play: player.video!.play,
    status: "playing",
    position: 0,
    duration: 240,
    title: "A song",
    ...more,
  });

/** Waits for `check`, for up to 2 seconds. */
async function until(check: () => boolean) {
  const end = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > end) throw new Error("It didn't happen in time");
    await Bun.sleep(5);
  }
}

test("does what the phone says", async () => {
  await cast(["a", "b", "c"]);
  expect(player.video).toMatchObject({ id: "a", paused: false });
  await receiver.pause();
  expect(player.video).toMatchObject({ paused: true });
  expect(receiver.status).toBe(PAUSED);
  await receiver.seek(140);
  expect(player.video).toMatchObject({ position: 140, paused: false });
  await receiver.setVolume({ level: 30, muted: false });
  expect(player.video).toMatchObject({ volume: 30 });
  await receiver.setVolume({ level: 30, muted: true });
  expect(player.video).toMatchObject({ volume: 0 });
});

test("plays the next one when a video ends, without showing the clock", async () => {
  await cast(["a", "b", "c"]);
  report();
  report({ status: "ended" });
  await until(() => player.video?.id === "b");
  await Bun.sleep(600); // longer than the clock is held back
  expect(shown).toEqual(["a", "b"]);
  expect(receiver.status).toBe(PLAYING);
});

test("brings the clock back when the phone stops the video", async () => {
  await cast(["a", "b", "c"]);
  await receiver.stop();
  await until(() => player.video === null);
  expect(receiver.status).toBe(STOPPED);
});

test("skips a video that can't play, after saying so", async () => {
  await cast(["a", "b", "c"]);
  report({ status: "blocked" });
  expect(player.video).toMatchObject({ id: "a", problem: "blocked" });
  await until(() => player.video?.id === "b");
  expect(player.video).toMatchObject({ problem: null });
});

test("gives up after five in a row that can't play", async () => {
  await cast(["a", "b", "c", "d", "e", "f", "g"]);
  for (const id of ["a", "b", "c", "d", "e"]) {
    await until(() => player.video?.id === id);
    report({ status: "blocked" });
  }
  await until(() => player.video === null);
  expect(shown).toEqual(["a", "b", "c", "d", "e", null]);
});

test("corrects the phone only when its idea of the position is off", async () => {
  await cast(["a", "b", "c"]);
  report();
  await until(() => told.at(-1)?.duration === 240);
  const before = told.length;
  report({ position: 1 });
  await Bun.sleep(20);
  expect(told.length).toBe(before);
  report({ position: 60 });
  await until(() => told.length > before);
  expect(told.at(-1)).toMatchObject({ position: 60, status: PLAYING });
});

test("plays nothing when Glance isn't on a TV", async () => {
  isOnTv = false;
  await cast(["a", "b", "c"]);
  expect(player.video).toBeNull();
  expect(receiver.status).toBe(STOPPED);
});

/** Stands in for the connection to YouTube. */
class FakeApp extends EventEmitter {
  connectedSenders: unknown[] = [];
  launched: string[] = [];
  isStopped = false;
  constructor(readonly fails: { start?: boolean; launch?: boolean } = {}) {
    super();
  }
  async start() {
    if (this.fails.start) throw new Error("no internet");
  }
  async launch(data: string) {
    if (this.fails.launch) throw new Error("refused");
    this.launched.push(data);
  }
  async stop() {
    this.isStopped = true;
  }
}

/** Starts it with these connections, which are used in turn. */
function start(...apps: FakeApp[]) {
  let used = 0;
  let isOpen = () => false;
  let launch: (data: string) => Promise<unknown>;
  let stopVideo: () => Promise<unknown>;
  const youTube = startYouTube({
    name: "Test",
    port: 0,
    player,
    retryMs: 5,
    connect: () => apps[used++] as never,
    discover: (options) => {
      ({ isOpen, launch, stopVideo } = options);
      return { port: 0, findPort: Promise.resolve(0), stop: async () => {} };
    },
  });
  return {
    youTube,
    isOpen: () => isOpen(),
    launch: (data: string) => launch(data),
    stopVideo: () => stopVideo(),
    used: () => used,
  };
}

test("can be found only while it's on a TV", async () => {
  const app = new FakeApp();
  const { youTube, isOpen, used } = start(app, new FakeApp());
  expect(isOpen()).toBe(false);
  expect(used()).toBe(0);
  youTube.setOnTv(true);
  await until(isOpen);
  youTube.setOnTv(false);
  await until(() => !isOpen() && app.isStopped);
  youTube.setOnTv(true);
  await until(isOpen);
  await youTube.stop();
});

test("connects again after trouble", async () => {
  const first = new FakeApp();
  const offline = new FakeApp({ start: true });
  const { youTube, isOpen, used } = start(first, offline, new FakeApp());
  youTube.setOnTv(true);
  await until(isOpen);
  first.emit("terminate", new Error("lost"));
  await until(() => used() === 3 && isOpen());
  await youTube.stop();
});

test("gets a new link when YouTube refuses a phone", async () => {
  const refuses = new FakeApp({ launch: true });
  const works = new FakeApp();
  const { youTube, isOpen, launch } = start(refuses, works);
  youTube.setOnTv(true);
  await until(isOpen);
  await launch("pairingCode=1");
  expect(refuses.isStopped).toBe(true);
  expect(works.launched).toEqual(["pairingCode=1"]);
  await youTube.stop();
});

test("doesn't drop a connected phone because another is refused", async () => {
  const app = new FakeApp({ launch: true });
  app.connectedSenders = ["a phone"];
  const { youTube, isOpen, launch } = start(app);
  youTube.setOnTv(true);
  await until(isOpen);
  await expect(launch("pairingCode=1")).rejects.toThrow("refused");
  expect(app.isStopped).toBe(false);
  await youTube.stop();
});

const PHONE = { app: "android-phone-13.14.55" };
const COMPUTER = { app: "youtube-desktop" };

/** Starts it with a video playing. `leave` is what the library does when someone goes. */
async function startPlaying() {
  const app = new FakeApp();
  const started = start(app);
  createApp("Test", started.youTube.receiver); // as in `beforeEach`
  started.youTube.setOnTv(true);
  await until(started.isOpen);
  await started.youTube.receiver.play(
    { id: "a", client: CLIENTS.YT } as never,
    0,
  );
  expect(player.video).toMatchObject({ id: "a" });
  return {
    ...started,
    app,
    leave: (who: object, droppedOff: boolean) =>
      app.emit("senderDisconnect", who, droppedOff),
  };
}

test("stops when someone disconnects, or a computer's tab closes", async () => {
  for (const [who, droppedOff] of [
    [PHONE, false],
    [COMPUTER, false],
    [COMPUTER, true],
  ] as const) {
    const { leave, youTube } = await startPlaying();
    leave(who, droppedOff);
    await until(() => player.video === null);
    await youTube.stop();
  }
});

test("stops on a goodbye, even after another phone went to sleep", async () => {
  const { leave, youTube } = await startPlaying();
  leave(PHONE, true);
  leave({ ...PHONE }, false);
  await until(() => player.video === null);
  await youTube.stop();
});

test("keeps playing when a phone goes to sleep, or others are connected", async () => {
  const { leave, youTube, app } = await startPlaying();
  leave(PHONE, true);
  app.connectedSenders = [PHONE];
  leave(COMPUTER, true);
  leave(COMPUTER, false);
  await Bun.sleep(600); // longer than the clock is held back
  expect(player.video).toMatchObject({ id: "a" });
  await youTube.stop();
});

test("stops the video when Chrome asks", async () => {
  const { stopVideo, youTube } = await startPlaying();
  await stopVideo();
  await until(() => player.video === null);
  await youTube.stop();
});
