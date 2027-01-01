// Keeps track of the video on the TV. The page there does the playing: it follows
// `video`, and reports back.
import type { PlayerReport } from "../player-message";
import type { Video } from "../types";

/** Long enough to read what's wrong. */
const PROBLEM_MS = 8_000;

/** Keeps a queue going. Without one, the clock comes back after each video. */
export type Queue = {
  /** The page said something about the video that's on. */
  reported: (report: PlayerReport) => void;
  /** It ended, or it can't play and the reason has been up for a while. */
  finished: (hadProblem: boolean) => void;
};

/**
 * `changed` is called when the pages need to know about something. `problemMs` is for
 * tests.
 */
export function createPlayer(changed: () => void, problemMs = PROBLEM_MS) {
  let video: Video | null = null;
  let queue: Queue | null = null;
  let giveUp: Timer | undefined;
  let plays = 0;
  let volume = 50;

  const change = (changes: Partial<Video>) => {
    if (!video) return;
    video = { ...video, ...changes };
    changed();
  };

  return {
    /** What should be on the TV, or null for the clock and weather. */
    get video() {
      return video;
    },
    /** From now on, `next` decides what happens after a video. */
    setQueue(next: Queue) {
      queue = next;
    },
    /** Starts a video, in place of any other. `position` is in seconds. */
    play(id: string, position = 0) {
      clearTimeout(giveUp);
      video = {
        id,
        play: ++plays,
        seeks: 0,
        position,
        paused: false,
        volume,
        title: "",
        problem: null,
      };
      changed();
    },
    pause: () => change({ paused: true }),
    resume: () => change({ paused: false }),
    seek: (position: number) =>
      change({ position, seeks: (video?.seeks ?? 0) + 1 }),
    /** From 0 to 100. The next video keeps it. */
    setVolume(level: number) {
      volume = Math.min(100, Math.max(0, level));
      change({ volume });
    },
    stop() {
      clearTimeout(giveUp);
      if (!video) return;
      video = null;
      changed();
    },
    /** Takes in what the page on the TV says. */
    report(report: PlayerReport) {
      const { play, status, position, title } = report;
      if (!video || play !== video.play) return; // about an earlier video
      const finish = (hadProblem: boolean) =>
        queue ? queue.finished(hadProblem) : this.stop();
      if (status === "ended") return finish(false);
      const problem =
        status === "blocked" || status === "failed" ? status : null;
      if (problem !== video.problem) {
        clearTimeout(giveUp);
        if (problem) giveUp = setTimeout(() => finish(true), problemMs);
      }
      const isNews = title !== video.title || problem !== video.problem;
      // Kept so that the page can carry on from here if it has to load again.
      video = { ...video, position, title, problem };
      if (isNews) changed();
      queue?.reported(report);
    },
  };
}
