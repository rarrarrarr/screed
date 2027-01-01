// Finds the videos before and after one, for the queue of a phone that's casting. The
// library can do this too, but only with a package that takes about 20 MB of memory.
import type { Video } from "yt-cast-receiver";
import { log } from "../log";

const URL = "https://www.youtube.com/youtubei/v1/next?prettyPrint=false";
const TIMEOUT_MS = 10_000;
/** YouTube's app for TVs. Its answers say what would play next there. */
const CLIENT = {
  clientName: "TVHTML5",
  clientVersion: "7.20230405.08.01",
  hl: "en",
};

type Neighbors = { previous: Video | null; next: Video | null };
/** Just enough of `fetch`, so that tests can replace it. */
type Fetch = (url: string, options: RequestInit) => Promise<Response>;

/** The part of YouTube's answer that says where a button would go. */
type Endpoint = {
  watchEndpoint?: {
    videoId?: string;
    playlistId?: string;
    index?: number;
    params?: string;
  };
};
/** All of these can be missing. */
type Renderer = {
  autoplayEndpointRenderer?: { endpoint?: Endpoint };
  autonavEndpointRenderer?: { endpoint?: Endpoint };
  mdxAutoplayVideoRenderer?: { navigationEndpoint?: Endpoint };
};

function toVideo(renderer: Renderer | undefined, { client }: Video) {
  const endpoint =
    renderer?.autoplayEndpointRenderer?.endpoint ??
    renderer?.mdxAutoplayVideoRenderer?.navigationEndpoint ??
    renderer?.autonavEndpointRenderer?.endpoint;
  const { videoId, playlistId, index, params } = endpoint?.watchEndpoint ?? {};
  if (!videoId) return null;
  return { id: videoId, client, context: { playlistId, index, params } };
}

type Answer = {
  contents?: {
    singleColumnWatchNextResults?: {
      autoplay?: {
        autoplay?: {
          sets?: {
            previousVideoRenderer?: Renderer;
            nextVideoRenderer?: Renderer;
            autoplayVideoRenderer?: Renderer;
          }[];
        };
      };
    };
  };
};

async function askYouTube(video: Video, fetch: Fetch): Promise<Neighbors> {
  const { playlistId, index, params } = video.context ?? {};
  const response = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      context: { client: CLIENT },
      videoId: video.id,
      playlistId,
      playlistIndex: index,
      params,
      enableMdxAutoplay: true,
      isMdxPlayback: true,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`YouTube answered ${response.status}`);
  const answer = (await response.json()) as Answer | null;
  const set =
    answer?.contents?.singleColumnWatchNextResults?.autoplay?.autoplay
      ?.sets?.[0];
  return {
    previous: toVideo(set?.previousVideoRenderer, video),
    next:
      toVideo(set?.nextVideoRenderer, video) ??
      toVideo(set?.autoplayVideoRenderer, video),
  };
}

/** `queue` has the IDs of the videos in it, or nothing if the phone didn't say. */
export async function findNeighbors(
  video: Video,
  queue: string[],
  fetch: Fetch = globalThis.fetch,
): Promise<Neighbors> {
  const { playlistId, index = -1 } = video.context ?? {};
  const inQueue = (index: number): Video | null => {
    const id = queue[index];
    if (!id) return null;
    return { id, client: video.client, context: { playlistId, index } };
  };
  const isKnown = queue[index] === video.id;
  const previous = isKnown ? inQueue(index - 1) : null;
  const next = isKnown ? inQueue(index + 1) : null;
  if (next) return { previous, next };

  // It's the last one, so this is what autoplay would play after it.
  try {
    const asked = await askYouTube(video, fetch);
    return { previous: previous ?? asked.previous, next: asked.next };
  } catch (error) {
    log.error("Couldn't ask YouTube what's next:", error);
    return { previous, next: null };
  }
}
