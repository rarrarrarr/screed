import { expect, test } from "bun:test";
import { join } from "node:path";
import { isQuiet, readSettings } from "./cast-settings";

const SERVER = "http://127.0.0.1:4321";
const read = (toml: string) => readSettings(toml, SERVER);

test("the example file gives each TV its own screen", async () => {
  const example = Bun.file(join(import.meta.dir, "../../cast.example.toml"));
  expect(read(await example.text())).toEqual([
    {
      name: "Living Room TV",
      url: `${SERVER}/`,
      quiet: null,
    },
    {
      name: "Office TV",
      url: `${SERVER}/wall`,
      quiet: { from: 23 * 60, to: 7 * 60 },
    },
  ]);
});

test("a TV can show a page from somewhere else", () => {
  const [tv] = read('[[tv]]\nname = "A"\nurl = "https://example.com/x"');
  expect(tv?.url).toBe("https://example.com/x");
});

test.each([
  ["", "at least one [[tv]]"],
  ['[[tv]]\nurl = "/"', "TV 1 needs a name"],
  ['[[tv]]\nname = "A"\n[[tv]]\nname = "A"', "listed twice"],
  ['[[tv]]\nname = "A"\nresolution = "1280x720"', '"resolution"'],
  ['[[tv]]\nname = "A"\nurl = "file:///etc/passwd"', "web address"],
  ['[[tv]]\nname = "A"\nvia = "chrome"', 'no setting called "via"'],
  ['[[tv]]\nname = "A"\nurl = "http://localhost:3000"', "a page on this PC"],
  ['[[tv]]\nname = "A"\nquiet = "11pm-7am"', "quiet must look like"],
  ['[[tv]]\nname = "A"\nquiet = "24:00-07:00"', "quiet must look like"],
])("explains what's wrong with %j", (toml, message) => {
  expect(() => read(toml)).toThrow(message);
});

test.each([
  ["23:00-07:00", ["23:00", "00:00", "06:59"], ["22:59", "07:00", "12:00"]],
  ["13:00-14:30", ["13:00", "14:29"], ["12:59", "14:30", "00:00"]],
])("quiet hours of %s", (quiet, during, outside) => {
  const [tv] = read(`[[tv]]\nname = "A"\nquiet = "${quiet}"`);
  const quietAt = (time: string) =>
    isQuiet(tv!, new Date(`2026-01-15T${time}:00`));
  expect(during.filter((time) => !quietAt(time))).toEqual([]);
  expect(outside.filter(quietAt)).toEqual([]);
});
