// Keeps track of the video on the TV. The page there does the playing: it follows
// `video`, and reports back.
import type { PlayerReport } from "../player-message";
import type { Video } from "../types";

/** `changed` is called when the pages need to know about something. */
export function createPlayer(changed: () => void) {
  let video: Video | null = null;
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
    /** Starts a video, in place of any other. `position` is in seconds. */
    play(id: string, position = 0) {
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
      if (!video) return;
      video = null;
      changed();
    },
    /** Takes in what the page on the TV says. */
    report({ play, status, position, title }: PlayerReport) {
      if (!video || play !== video.play) return; // about an earlier video
      if (status === "ended") return this.stop();
      const problem =
        status === "blocked" || status === "failed" ? status : null;
      const isNews = title !== video.title || problem !== video.problem;
      // Kept so that the page can carry on from here if it has to load again.
      video = { ...video, position, title, problem };
      if (isNews) changed();
    },
  };
}
