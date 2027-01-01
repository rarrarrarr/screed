import { expect, test } from "bun:test";
import { isHostName, pageAddresses } from "./page-address";

const PAGE = "http://192.0.2.1:4399/wall?x=1#y";

test("tries a public name for this PC, then its number", () => {
  expect(pageAddresses(PAGE)).toEqual([
    "http://192-0-2-1.sslip.io:4399/wall?x=1#y",
    PAGE,
  ]);
});

test("uses your own name instead, if there is one", () => {
  expect(pageAddresses(PAGE, "screed.example.com")).toEqual([
    "http://screed.example.com:4399/wall?x=1#y",
    PAGE,
  ]);
});

test("uses only the number if the name is empty", () => {
  expect(pageAddresses(PAGE, "")).toEqual([PAGE]);
});

test.each([
  ["screed.example.com", true],
  ["my-pc", true],
  ["http://screed.example.com", false],
  ["screed.example.com:4399", false],
  ["screed.example.com/wall", false],
  ["192.0.2.1", false],
  ["two words", false],
])("isHostName(%j) is %p", (host, expected) => {
  expect(isHostName(host)).toBe(expected);
});
