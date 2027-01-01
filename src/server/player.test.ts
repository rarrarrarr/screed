import { beforeEach, expect, test } from "bun:test";
import type { PlayerReport } from "../player-message";
import { createPlayer } from "./player";

let changes: number;
let player: ReturnType<typeof createPlayer>;
beforeEach(() => {
  changes = 0;
  player = createPlayer(() => changes++);
});

const report = (more: Partial<PlayerReport> = {}): PlayerReport => ({
  type: "report",
  play: player.video!.play,
  status: "playing",
  position: 30,
  duration: 240,
  title: "A song",
  ...more,
});

test("plays, pauses, jumps and stops", () => {
  expect(player.video).toBeNull();
  player.play("abc", 71);
  expect(player.video).toMatchObject({
    id: "abc",
    position: 71,
    paused: false,
  });
  player.pause();
  expect(player.video).toMatchObject({ paused: true });
  player.resume();
  player.seek(140);
  expect(player.video).toMatchObject({
    paused: false,
    position: 140,
    seeks: 1,
  });
  player.stop();
  expect(player.video).toBeNull();
  expect(changes).toBe(5);
});

test("does nothing without a video", () => {
  player.pause();
  player.seek(5);
  player.stop();
  expect(player.video).toBeNull();
  expect(changes).toBe(0);
});

test("the same video can play twice, and the volume stays", () => {
  player.setVolume(130);
  player.play("abc");
  const first = player.video!;
  expect(first.volume).toBe(100);
  player.setVolume(20);
  player.play("abc");
  expect(player.video!.play).not.toBe(first.play);
  expect(player.video!.volume).toBe(20);
});

test("tells the pages about a new title, but not about every position", () => {
  player.play("abc");
  changes = 0;
  player.report(report());
  expect(player.video).toMatchObject({ title: "A song", position: 30 });
  expect(changes).toBe(1);
  player.report(report({ position: 35 }));
  expect(player.video).toMatchObject({ position: 35 });
  expect(changes).toBe(1);
});

test("goes back to the clock when the video ends", () => {
  player.play("abc");
  player.report(report({ status: "ended" }));
  expect(player.video).toBeNull();
});

test("says what's wrong, until it plays", () => {
  player.play("abc");
  player.report(report({ status: "blocked" }));
  expect(player.video).toMatchObject({ problem: "blocked" });
  player.report(report());
  expect(player.video).toMatchObject({ problem: null });
});

test("ignores a late report about the video before", () => {
  player.play("abc");
  const late = report({ status: "ended" });
  player.play("def");
  player.report(late);
  expect(player.video).toMatchObject({ id: "def" });
});

test("leaves it to the queue what comes after a video", () => {
  const finished: boolean[] = [];
  const queue = { reported() {}, finished: (p: boolean) => finished.push(p) };
  player.setQueue(queue);
  player.play("abc");
  player.report(report({ status: "ended" }));
  expect(finished).toEqual([false]);
  expect(player.video).toMatchObject({ id: "abc" });
});

test("gives up on a video that can't play, unless it plays after all", async () => {
  player = createPlayer(() => changes++, 20);
  player.play("abc");
  player.report(report({ status: "failed" }));
  player.report(report());
  await Bun.sleep(40);
  expect(player.video).toMatchObject({ id: "abc" });
  player.report(report({ status: "failed" }));
  await Bun.sleep(40);
  expect(player.video).toBeNull();
});
