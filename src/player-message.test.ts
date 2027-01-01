import { expect, test } from "bun:test";
import { readPlayerMessage } from "./player-message";

const report = {
  type: "report",
  play: 3,
  status: "playing",
  position: 12.5,
  duration: 240,
  title: "A song",
};
const read = (message: unknown) => readPlayerMessage(JSON.stringify(message));

test("reads both kinds, and drops anything extra", () => {
  expect(read({ type: "ready", x: 1 })).toEqual({ type: "ready" });
  expect(read({ ...report, x: 1 })).toEqual(report as never);
});

test("shortens a very long title", () => {
  expect(read({ ...report, title: "x".repeat(999) })).toMatchObject({
    title: "x".repeat(200),
  });
});

test.each([
  ["another type", { type: "play" }],
  ["no type", {}],
  ["null", null],
  ["a list", [report]],
  ["an unknown status", { ...report, status: "dancing" }],
  ["a position that isn't a number", { ...report, position: "12" }],
  ["a position before the start", { ...report, position: -1 }],
  ["no duration", { ...report, duration: undefined }],
  ["no title", { ...report, title: null }],
])("refuses %s", (_, message) => {
  expect(read(message)).toBeNull();
});

test("refuses what isn't JSON, isn't text, or is too long", () => {
  expect(readPlayerMessage("{")).toBeNull();
  expect(readPlayerMessage(new Uint8Array([1]))).toBeNull();
  expect(read({ ...report, title: "x".repeat(5_000) })).toBeNull();
});
