import { expect, test } from "bun:test";
import { decode, encode, readName, readShowing } from "./chromecast";

const label = (text: string) =>
  Buffer.concat([Buffer.from([Buffer.byteLength(text)]), Buffer.from(text)]);

/** An mDNS answer like a Chromecast's: its service, then its details. */
function answer(...details: string[]) {
  const question = [label("_googlecast"), label("_tcp"), label("local")];
  const record = (type: number, data: Buffer) =>
    Buffer.concat([
      Buffer.from([0xc0, 12]), // the same name as in the question
      Buffer.from([0, type, 0, 1, 0, 0, 0, 120, 0, data.length]),
      data,
    ]);
  return Buffer.concat([
    Buffer.from([0, 0, 0x84, 0, 0, 1, 0, 1, 0, 0, 0, 1]),
    ...question,
    Buffer.from([0, 0, 12, 0, 1]),
    record(12, Buffer.from([0xc0, 12])),
    record(16, Buffer.concat(details.map(label))),
  ]);
}

test("reads a Chromecast's name from its mDNS answer", () => {
  const packet = answer("id=123", "md=Chromecast", "fn=Zoë's TV", "st=0");
  expect(readName(packet)).toBe("Zoë's TV");
});

test("ignores other mDNS answers, and ones that are cut short", () => {
  const packet = answer("id=123", "fn=TV");
  expect(readName(answer("id=123"))).toBeNull();
  expect(readName(packet.subarray(0, 60))).toBeNull();
  expect(readName(Buffer.alloc(0))).toBeNull();
});

test("reads back messages that arrive in pieces", () => {
  const first = { type: "PING" };
  const second = { type: "RECEIVER_STATUS", text: "é".repeat(200) };
  const data = Buffer.concat([encode("a", first), encode("b", second)]);
  const cut = data.length - 5;

  const start = decode(data.subarray(0, cut));
  expect(start.payloads).toEqual([first]);
  const end = decode(Buffer.concat([start.rest, data.subarray(cut)]));
  expect(end.payloads).toEqual([second]);
  expect(end.rest).toHaveLength(0);
});

test("addresses a message to the Chromecast, or to an app on it", () => {
  expect(encode("a", {}).toString()).toContain("receiver-0");
  const toApp = encode("a", {}, "app-1").toString();
  expect(toApp).toContain("app-1");
  expect(toApp).not.toContain("receiver-0");
});

test("tells the idle screen from an app", () => {
  const status = (...applications: object[]) =>
    readShowing({
      type: "RECEIVER_STATUS",
      status: { applications },
    } as Parameters<typeof readShowing>[0]);
  const idle = {
    displayName: "Backdrop",
    sessionId: "1",
    isIdleScreen: true,
  };

  expect(status(idle)).toEqual({ idle: true });
  expect(status()).toEqual({ idle: true });
  expect(status({ displayName: "YouTube", sessionId: "2" })).toEqual({
    idle: false,
    app: "YouTube",
    session: "2",
  });
});
