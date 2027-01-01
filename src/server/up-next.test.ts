import { expect, test } from "bun:test";
import { findNeighbors } from "./up-next";

const client = { key: "YT", theme: "cl", name: "YouTube" } as const;
const video = (id: string, index?: number) => ({
  id,
  client,
  context: { playlistId: "list", index },
});

const endpoint = (videoId: string) => ({
  endpoint: { watchEndpoint: { videoId, playlistId: "mix", index: 7 } },
});
let asked: unknown[] = [];
/** Stands in for YouTube. */
const answer = (set: unknown, status = 200) => {
  asked = [];
  return async (_: string, { body }: RequestInit) => {
    asked.push(JSON.parse(String(body)));
    const autoplay = { autoplay: { sets: [set] } };
    const contents = { singleColumnWatchNextResults: { autoplay } };
    return Response.json({ contents }, { status });
  };
};

test("goes by the phone's queue, without asking YouTube", async () => {
  const queue = ["a", "b", "c"];
  const found = await findNeighbors(video("b", 1), queue, answer({}));
  expect(found).toEqual({ previous: video("a", 0), next: video("c", 2) });
  expect(asked).toEqual([]);
});

test("asks what autoplay would play after the last one", async () => {
  const set = {
    previousVideoRenderer: { autoplayEndpointRenderer: endpoint("x") },
    autoplayVideoRenderer: { autonavEndpointRenderer: endpoint("d") },
  };
  const found = await findNeighbors(video("b", 1), ["a", "b"], answer(set));
  expect(found.previous).toEqual(video("a", 0));
  expect(found.next).toMatchObject({
    id: "d",
    client,
    context: { playlistId: "mix", index: 7 },
  });
  expect(asked).toMatchObject([
    { videoId: "b", playlistId: "list", playlistIndex: 1 },
  ]);
});

test("asks about both when the phone sent no queue", async () => {
  const set = {
    previousVideoRenderer: { autoplayEndpointRenderer: endpoint("a") },
    nextVideoRenderer: { autoplayEndpointRenderer: endpoint("c") },
    autoplayVideoRenderer: { autonavEndpointRenderer: endpoint("z") },
  };
  const found = await findNeighbors(video("b", 1), [], answer(set));
  expect(found.previous?.id).toBe("a");
  expect(found.next?.id).toBe("c");
});

test("carries on without autoplay when YouTube's answer is no use", async () => {
  const nothing = { previous: null, next: null };
  const lone = video("b", 0);
  expect(await findNeighbors(lone, ["b"], answer({}))).toEqual(nothing);
  expect(await findNeighbors(lone, ["b"], answer({}, 500))).toEqual(nothing);
  const broken = async () => new Response("<html>");
  expect(await findNeighbors(lone, ["b"], broken)).toEqual(nothing);
});
