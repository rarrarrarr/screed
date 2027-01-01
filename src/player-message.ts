// What the page on a TV tells the server about its video. Everything else between them
// goes the other way. `cast` checks these too, before it passes them on.

const STATUSES = [
  "loading",
  "playing",
  "paused",
  "ended",
  /** The video's owner doesn't let it play in other pages. */
  "blocked",
  "failed",
] as const;

export type PlayerReport = {
  type: "report";
  /** Which play this is about, from `Video`, because a report can arrive late. */
  play: number;
  status: (typeof STATUSES)[number];
  /** In seconds. */
  position: number;
  /** In seconds. 0 until it's known. */
  duration: number;
  title: string;
};

/** `ready` is sent once per connection, by a page that can play videos. */
export type PlayerMessage = { type: "ready" } | PlayerReport;

/** No message is longer than this, in bytes. */
export const LONGEST_MESSAGE = 2048;
const LONGEST_TITLE = 200;

const isAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** A copy with nothing extra in it, or null if it isn't one of these messages. */
export function readPlayerMessage(data: unknown): PlayerMessage | null {
  if (typeof data !== "string" || data.length > LONGEST_MESSAGE) return null;
  let message: Record<string, unknown> | null;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (message?.type === "ready") return { type: "ready" };
  if (message?.type !== "report") return null;
  const { play, position, duration, title } = message;
  const status = STATUSES.find((status) => status === message.status);
  if (!status || !isAmount(play) || !isAmount(position)) return null;
  if (!isAmount(duration) || typeof title !== "string") return null;
  return {
    type: "report",
    play,
    status,
    position,
    duration,
    title: title.slice(0, LONGEST_TITLE),
  };
}
