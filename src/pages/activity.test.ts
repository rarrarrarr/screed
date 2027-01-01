import { expect, test } from "bun:test";
import { age, splitByActivity } from "./activity";
import type { Repo } from "../types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = 1_800_000_000_000;

const repo = (
  name: string,
  commitAge: number | null,
  more: Partial<Repo> = {},
): Repo => ({
  name,
  branch: "main",
  changes: 0,
  ahead: 0,
  behind: 0,
  pullNeeded: false,
  lastCommit:
    commitAge === null ? null : { time: now - commitAge, subject: "" },
  gitHubName: null,
  ...more,
});
const names = (repos: Repo[]) => repos.map((r) => r.name);

test("repos with a commit in the last 14 days are active, newest first", () => {
  const { active, quiet } = splitByActivity(
    [
      repo("last-week", 7 * DAY),
      repo("too-old", 14 * DAY),
      repo("today", HOUR),
      repo("just-in", 14 * DAY - 1),
      repo("no-commits", null),
    ],
    now,
    10,
  );
  expect(names(active)).toEqual(["today", "last-week", "just-in"]);
  expect(names(quiet)).toEqual(["no-commits", "too-old"]);
});

test("quiet repos with the most waiting in them come first", () => {
  const old = 30 * DAY;
  const { quiet } = splitByActivity(
    [
      repo("b-clean", old),
      repo("a-clean", old),
      repo("ahead", old, { ahead: 1 }),
      repo("few", old, { changes: 2 }),
      repo("many", old, { changes: 9 }),
    ],
    now,
    10,
  );
  expect(names(quiet)).toEqual(["many", "few", "ahead", "a-clean", "b-clean"]);
});

test("active repos that don't fit join the quiet ones instead of vanishing", () => {
  const { active, quiet } = splitByActivity(
    [repo("a", HOUR), repo("b", 2 * HOUR), repo("c", 3 * HOUR)],
    now,
    2,
  );
  expect(names(active)).toEqual(["a", "b"]);
  expect(names(quiet)).toEqual(["c"]);
});

test("ages are rounded down, and a clock that's slightly off isn't negative", () => {
  expect(age(now + 5_000, now)).toBe("now");
  expect(age(now - 59_000, now)).toBe("now");
  expect(age(now - 60_000, now)).toBe("1m ago");
  expect(age(now - 2 * HOUR + 1, now)).toBe("1h ago");
  expect(age(now - 3 * DAY, now)).toBe("3d ago");
});
