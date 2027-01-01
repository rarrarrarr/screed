// The video on Glance, in YouTube's own player. Only the page on the TV plays it, or the
// sound would come from every open page.
import type { PlayerReport } from "../player-message";
import type { Video } from "../types";
import { el, send } from "./page";

const REPORT_MS = 5_000;
const LOAD_MS = 20_000;

/** The parts of YouTube's player that this uses. */
type YouTubePlayer = {
  loadVideoById: (video: { videoId: string; startSeconds: number }) => void;
  cueVideoById: (video: { videoId: string; startSeconds: number }) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (level: number) => void;
  setOption: (module: string, option: string, value: object) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getVideoData: () => { title?: string } | undefined;
};
type YouTube = {
  Player: new (
    id: string,
    options: {
      width: string;
      height: string;
      playerVars: Record<string, string | number>;
      events: {
        onReady: () => void;
        onStateChange: (event: { data: number }) => void;
        onError: (event: { data: number }) => void;
        onApiChange: () => void;
      };
    },
  ) => YouTubePlayer;
};
declare global {
  var YT: Partial<YouTube> | undefined;
  var onYouTubeIframeAPIReady: (() => void) | undefined;
}

/** YouTube's numbers for what the player is doing. The others don't matter here. */
const STATUS: Record<number, PlayerReport["status"]> = {
  0: "ended",
  1: "playing",
  2: "paused",
  3: "loading",
};
/** YouTube's errors for a video that its owner doesn't let other pages play. */
const BLOCKED = [101, 150];

let player: YouTubePlayer | null = null;
let isReady = false;
let isLoading = false;
let wanted: Video | null = null;
/** What the player was last told. */
let done: Video | null = null;

function report(status: PlayerReport["status"]) {
  const video = done ?? wanted;
  if (!video) return;
  send({
    type: "report",
    play: video.play,
    status,
    position: (isReady && player?.getCurrentTime()) || video.position,
    duration: (isReady && player?.getDuration()) || 0,
    title: (isReady && player?.getVideoData()?.title) || video.title,
  });
}

/** Loads YouTube's player the first time there's a video, and not before. */
function load() {
  if (isLoading) return;
  isLoading = true;
  const failed = setTimeout(() => {
    isLoading = isReady; // so that the next video tries again
    if (!isReady) report("failed");
  }, LOAD_MS);

  const create = () => {
    player = new globalThis.YT!.Player!("player", {
      width: "100%",
      height: "100%",
      playerVars: {
        autoplay: 1,
        controls: 0,
        playsinline: 1,
        rel: 0,
        origin: location.origin,
      },
      events: {
        onReady() {
          clearTimeout(failed);
          isReady = true;
          setInterval(() => {
            if (done && !done.paused && !done.problem) report("playing");
          }, REPORT_MS);
          follow();
        },
        onStateChange({ data }) {
          const status = STATUS[data];
          if (status && done) report(status);
        },
        onError: ({ data }) =>
          report(BLOCKED.includes(data) ? "blocked" : "failed"),
        // Each video's captions have just loaded, and YouTube may have turned them on. No
        // setting keeps them off, and `unloadModule("captions")` doesn't either.
        onApiChange: () => player?.setOption("captions", "track", {}),
      },
    });
  };
  if (globalThis.YT?.Player) return create();
  globalThis.onYouTubeIframeAPIReady = create;
  const script = document.createElement("script");
  script.src = "https://www.youtube.com/iframe_api";
  document.head.append(script);
}

/** Tells the player only what has changed since the last time. */
function follow() {
  if (!player || !isReady) return;
  const last = done;
  done = wanted;
  if (!wanted) {
    if (last) player.stopVideo();
    return;
  }
  if (wanted.volume !== last?.volume) player.setVolume(wanted.volume);
  if (wanted.play !== last?.play) {
    const video = { videoId: wanted.id, startSeconds: wanted.position };
    // The second one shows the video without playing it.
    if (!wanted.paused) player.loadVideoById(video);
    else player.cueVideoById(video);
    return;
  }
  if (wanted.seeks !== last.seeks) player.seekTo(wanted.position, true);
  if (wanted.paused !== last.paused) {
    if (wanted.paused) player.pauseVideo();
    else player.playVideo();
  }
}

const PROBLEMS = {
  blocked: "Can't play this video",
  failed: "The video didn't load",
};

/** `isPlayer` is true only for the page that should play it. */
export function renderVideo(video: Video | null, isPlayer: boolean) {
  wanted = isPlayer ? video : null;
  const main = document.querySelector("main")!;
  main.classList.toggle("with-video", wanted !== null);
  main.classList.toggle("video-elsewhere", video !== null && !isPlayer);
  main.classList.toggle("video-failed", Boolean(wanted?.problem));
  el("video").hidden = wanted === null;
  el("playing").textContent =
    video && !isPlayer ? `On the TV: ${video.title || "a video"}` : "";
  el("video-problem").textContent = wanted?.problem
    ? PROBLEMS[wanted.problem]
    : "";
  if (wanted) load();
  follow();
}
