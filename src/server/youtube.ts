// Makes Glance a TV that YouTube's apps can cast to. A phone finds this PC on the home
// network (discovery.ts). After that, it and this PC talk through YouTube's servers, which
// `yt-cast-receiver` takes care of. This isn't an official way in, so it can stop working.
import { hostname } from "node:os";
import {
  PLAYER_STATUSES,
  RESET_PLAYER_ON_DISCONNECT_POLICIES,
} from "yt-cast-receiver/dist/lib/Constants.js";
import Receiver, {
  type PlayerState,
  type Volume,
} from "yt-cast-receiver/dist/lib/Player.js";
import PlaylistRequestHandler from "yt-cast-receiver/dist/lib/app/PlaylistRequestHandler.js";
import type Playlist from "yt-cast-receiver/dist/lib/app/Playlist.js";
import type Sender from "yt-cast-receiver/dist/lib/app/Sender.js";
import type Video from "yt-cast-receiver/dist/lib/app/Video.js";
import YouTubeApp from "yt-cast-receiver/dist/lib/app/YouTubeApp.js";
import { createDiscovery } from "./discovery";
import { log } from "../log";
import type { PlayerReport } from "../player-message";
import type { createPlayer } from "./player";
import { findNeighbors } from "./up-next";

const RETRY_MS = 10_000;
const LONGEST_RETRY_MS = 10 * 60_000;
const GOODBYE_MS = 5_000;
const LINK_MS = 10_000;
/** How long the clock stays away between two videos. */
const BETWEEN_MS = 500;
/** How far off a phone's idea of the position can get before it's told, in seconds. */
const DRIFT = 2;
/** After this many videos in a row that can't play, the rest probably can't either. */
const MOST_PROBLEMS = 5;
/** YouTube has been seen refusing new phones after about two weeks with one link. */
const OLD_LINK_MS = 7 * 24 * 60 * 60_000;

type Player = ReturnType<typeof createPlayer>;

/** What phones control. It passes everything on to `player`, and tells them how it goes. */
export class GlanceReceiver extends Receiver {
  #player: Player;
  #isOnTv: () => boolean;
  #volume: Volume = { level: 50, muted: false };
  #position = 0;
  /** When `#position` was right, or null while the video stands still. */
  #movingSince: number | null = null;
  #duration = 0;
  /** What the phones were last told, and when. */
  #told = { position: 0, duration: 0, at: 0 };
  #problems = 0;
  #stopSoon: Timer | undefined;

  constructor(player: Player, isOnTv: () => boolean) {
    super();
    this.#player = player;
    this.#isOnTv = isOnTv;
    player.setQueue({
      reported: (report) => this.#reported(report),
      finished: (hadProblem) =>
        void this.#finished(hadProblem).catch((error) =>
          log.error("Couldn't play the next video:", error),
        ),
    });
    this.on("state", ({ current }: { current: PlayerState }) => {
      const { position, duration } = current;
      this.#told = { position, duration, at: Date.now() };
    });
  }

  #setPosition(position: number, isMoving: boolean) {
    this.#position = position;
    this.#movingSince = isMoving ? Date.now() : null;
  }

  #reported({ status, position, duration }: PlayerReport) {
    this.#setPosition(position, status === "playing");
    this.#duration = Math.round(duration);
    if (status === "playing") this.#problems = 0;
    if (this.status !== PLAYER_STATUSES.PLAYING) return;
    // Phones count along on their own, so they only need to hear when they're wrong.
    const told = this.#told;
    const expected = told.position + (Date.now() - told.at) / 1000;
    const isOff = Math.abs(position - expected) > DRIFT;
    if (isOff || told.duration !== this.#duration)
      void this.notifyExternalStateChange();
  }

  async #finished(hadProblem: boolean) {
    this.#problems = hadProblem ? this.#problems + 1 : 0;
    const finished = this.#player.video?.play;
    // While the phone is changing the queue, `next()` would do nothing.
    while (this.queue.isUpdating) await Bun.sleep(100);
    if (this.#player.video?.play !== finished) return; // Someone chose another.
    if (this.#problems >= MOST_PROBLEMS) {
      log.warn(
        `Stopped, because ${MOST_PROBLEMS} videos in a row didn't play.`,
      );
      this.#problems = 0;
      await this.stop();
    } else if (await this.next()) return;
    this.#player.stop();
  }

  protected async doPlay(video: Video, position: number) {
    clearTimeout(this.#stopSoon);
    if (!this.#isOnTv()) return false;
    log.info("Starting a video.");
    this.#setPosition(position, false);
    this.#duration = 0;
    this.#player.play(video.id, position);
    return true;
  }
  protected async doPause() {
    this.#setPosition(await this.doGetPosition(), false);
    this.#player.pause();
    return true;
  }
  protected async doResume() {
    this.#setPosition(this.#position, true);
    this.#player.resume();
    return true;
  }
  protected async doStop() {
    this.#setPosition(0, false);
    // It also stops before each new video. Waiting keeps the clock from flashing up.
    clearTimeout(this.#stopSoon);
    this.#stopSoon = setTimeout(() => this.#player.stop(), BETWEEN_MS);
    return true;
  }
  protected async doSeek(position: number) {
    this.#setPosition(position, this.#movingSince !== null);
    this.#player.seek(position);
    return true;
  }
  protected async doSetVolume(volume: Volume) {
    this.#volume = volume;
    this.#player.setVolume(volume.muted ? 0 : volume.level);
    return true;
  }
  protected async doGetVolume() {
    return this.#volume;
  }
  protected async doGetPosition() {
    const since = this.#movingSince;
    const moved = since === null ? 0 : (Date.now() - since) / 1000;
    return Math.floor(this.#position + moved);
  }
  protected async doGetDuration() {
    return this.#duration;
  }
}

class UpNext extends PlaylistRequestHandler {
  getPreviousNextVideos(video: Video, playlist: Playlist) {
    return findNeighbors(video, playlist.videoIds);
  }
}

/** Sent all the time, or not about what's playing. */
const DULL = new Set([
  "noop",
  "loungeStatus",
  "remoteConnected",
  "remoteDisconnected",
  "getNowPlaying",
  "getVolume",
  "setVolume",
  "getSubtitlesTrack",
  "setSubtitlesTrack",
  "getPartyGamesMode",
  "getDiscoveryDeviceId",
]);

/** What a queue from a phone says, without naming any video or person. */
function describeQueue(payload: unknown, playing: string | undefined) {
  const { videoId, videoIds, currentIndex, eventDetails } = (payload ??
    {}) as Record<string, unknown>;
  const count = videoIds ? String(videoIds).split(",").length : 0;
  const event = String(eventDetails).match(/"eventType":"(\w+)"/)?.[1];
  const which = !videoId
    ? "no video chosen"
    : `${videoId === playing ? "the same" : "another"} video, number ${Number(currentIndex) + 1}`;
  return `${which}, ${count} in the queue, ${event ?? "no event"}`;
}

/** The library's log. Only the text, as its other values hold keys and people's names. */
const createLibraryLog = (receiver: GlanceReceiver) => {
  const toText = (parts: unknown[]) =>
    parts
      .map((part) => (part instanceof Error ? part.message : part))
      .filter((part) => typeof part === "string")
      .join(" ");
  return {
    error: (...parts: unknown[]) => log.warn(toText(parts)),
    warn: (...parts: unknown[]) => log.warn(toText(parts)),
    info() {},
    /** The only place where the library tells what phones ask for. */
    debug(text: unknown, payload?: unknown) {
      const asked = String(text).match(
        /\((YouTube[\w ]*)\) Incoming message: '(\w+)'$/,
      );
      if (asked && !DULL.has(asked[2]!)) {
        log.info(`A device asked for "${asked[2]}" (${asked[1]}).`);
      }
      if (/Playlist' message payload:$/.test(String(text))) {
        const playing = receiver.queue.current?.id;
        log.info(`That's ${describeQueue(payload, playing)}.`);
      }
    },
    setLevel() {},
  };
};

export const createApp = (name: string, receiver: GlanceReceiver) =>
  new YouTubeApp(receiver, {
    screenName: name,
    brand: "screed",
    model: "Glance",
    dataStore: null,
    logger: createLibraryLog(receiver),
    playlistRequestHandler: new UpNext(),
    // Otherwise the music would stop whenever the phone goes to sleep.
    resetPlayerOnDisconnectPolicy:
      RESET_PLAYER_ON_DISCONNECT_POLICIES.ALL_EXPLICITLY_DISCONNECTED,
  });

/** Such as "android-phone-20.1.2, 2 connected now". */
function describeSender({ app }: Sender, { connectedSenders }: YouTubeApp) {
  const kind = app?.match(/^[\w.-]{1,40}$/)?.[0] ?? "unknown";
  return `${kind}, ${connectedSenders.length} connected now`;
}

/** The same for each name on each PC, so that phones don't see a new TV each time. */
function toId(name: string) {
  const hash = new Bun.CryptoHasher("sha256")
    .update(`screed ${hostname()} ${name}`)
    .digest("hex");
  return hash.replace(
    /^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/,
    "$1-$2-5$3-8$4-$5",
  );
}

type Options = {
  name: string;
  port: number;
  player: Player;
  /** For tests. */
  connect?: typeof createApp;
  discover?: typeof createDiscovery;
  retryMs?: number;
};

/** Phones can cast to Glance while it's on a TV, which is what `setOnTv` says. */
export function startYouTube(options: Options) {
  const { name, port, player, retryMs = RETRY_MS } = options;
  const { connect = createApp, discover = createDiscovery } = options;
  let isOnTv = false;
  let isRunning = false;
  let link: { app: YouTubeApp; since: number } | null = null;
  /** Ends the current link. */
  let end = () => {};
  /** Whoever waits for the next link. */
  let linked = Promise.withResolvers<void>();

  const receiver = new GlanceReceiver(player, () => isOnTv);

  /** `droppedOff` is for a phone that went to sleep or a closed tab. The video goes on. */
  function disconnected(app: YouTubeApp, sender: Sender, droppedOff: boolean) {
    if (link?.app !== app) return; // An old link is ending.
    const how = droppedOff ? "dropped off" : "disconnected";
    log.info(`A device ${how} (${describeSender(sender, app)}).`);
    if (droppedOff || app.connectedSenders.length > 0) return;
    // The library does this too, but not if a phone has ever dropped off and stayed away.
    receiver
      .reset()
      .catch((error) => log.error("Couldn't stop the video:", error));
  }

  async function keepLinked() {
    if (isRunning) return;
    isRunning = true;
    let wait = retryMs;
    while (isOnTv) {
      const app = connect(name, receiver);
      const ended = Promise.withResolvers<void>();
      end = ended.resolve;
      app.on("error", (error) => log.warn(error.message));
      app.on("senderConnect", (sender) =>
        log.info(`A device connected (${describeSender(sender, app)}).`),
      );
      app.on("senderDisconnect", (sender, droppedOff) =>
        disconnected(app, sender, droppedOff),
      );
      app.on("terminate", (error) => {
        log.warn(`Lost YouTube: ${error.message}. Trying again.`);
        ended.resolve();
      });
      try {
        await app.start();
        link = { app, since: Date.now() };
        wait = retryMs;
        linked.resolve();
        linked = Promise.withResolvers();
        log.info(`Phones can cast YouTube videos to "${name}".`);
        await ended.promise;
        link = null;
        // It says goodbye to YouTube, which could take forever without the internet.
        await Promise.race([app.stop(), Bun.sleep(GOODBYE_MS)]);
      } catch (error) {
        link = null;
        log.error("Couldn't connect to YouTube:", error);
        await Promise.race([Bun.sleep(wait), ended.promise]);
        wait = Math.min(wait * 2, LONGEST_RETRY_MS);
      }
    }
    isRunning = false;
  }

  /** A new link, which is also a new TV as far as YouTube knows. */
  async function relink() {
    const next = linked.promise;
    end();
    await Promise.race([
      next,
      Bun.sleep(LINK_MS).then(() => {
        throw new Error("YouTube took too long");
      }),
    ]);
  }

  const discovery = discover({
    name,
    id: toId(name),
    port,
    isOpen: () => link !== null,
    stopVideo: () => receiver.reset(),
    async launch(data) {
      const isOld = link && Date.now() - link.since > OLD_LINK_MS;
      if (isOld && link?.app.connectedSenders.length === 0) await relink();
      try {
        await link?.app.launch(data);
      } catch (error) {
        if (link?.app.connectedSenders.length !== 0) throw error;
        log.warn("YouTube refused a phone. Trying again with a new link.");
        await relink();
        await link?.app.launch(data);
      }
    },
  });

  return {
    receiver,
    /** Without a TV, phones don't see Glance, and the ones connected to it let go. */
    setOnTv(value: boolean) {
      if (isOnTv === value) return;
      isOnTv = value;
      if (value) void keepLinked();
      else end();
    },
    async stop() {
      this.setOnTv(false);
      await discovery.stop();
    },
  };
}
