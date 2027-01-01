import { afterAll, beforeAll, expect, test } from "bun:test";
import { createSocket } from "node:dgram";
import { createDiscovery, neighborOf } from "./discovery";

const address = (address: string, netmask: string, internal = false) =>
  ({ address, netmask, internal, family: "IPv4" }) as never;

// This PC passes for a neighbor, so that the tests don't use the network.
const thisPC = { test: [address("127.0.0.1", "255.0.0.0")] };
const ID = "00000000-0000-5000-8000-000000000000";

let isOpen = true;
let interfaces: Record<string, never[]> = thisPC;
let launched: string[] = [];
let launchFails = false;
let stops = 0;
let discovery: ReturnType<typeof createDiscovery>;
let url: string;

beforeAll(() => {
  discovery = createDiscovery({
    name: "Tom & Jerry's TV",
    id: ID,
    port: 0,
    hostname: "127.0.0.1",
    findPort: 0,
    interfaces: () => interfaces,
    isOpen: () => isOpen,
    async launch(data) {
      if (launchFails) throw new Error("no");
      launched.push(data);
    },
    async stopVideo() {
      stops++;
    },
  });
  url = `http://127.0.0.1:${discovery.port}`;
});
afterAll(() => discovery.stop());

/** Asks who's there, as a phone does. Null if there's no answer. */
async function search(target: string) {
  const phone = createSocket("udp4");
  const answer = new Promise<string>((resolve) =>
    phone.once("message", (packet) => resolve(packet.toString())),
  );
  const question = `M-SEARCH * HTTP/1.1\r\nMAN: "ssdp:discover"\r\nST: ${target}\r\n\r\n`;
  phone.send(question, await discovery.findPort, "127.0.0.1");
  const result = await Promise.race([answer, Bun.sleep(300).then(() => null)]);
  phone.close();
  return result;
}

const post = (headers = {}, body = "pairingCode=1&theme=cl") =>
  fetch(`${url}/apps/YouTube`, { method: "POST", body, headers });

const stop = (headers = {}) =>
  fetch(`${url}/apps/YouTube/run`, { method: "DELETE", headers });

test("knows which addresses are on this PC's networks", () => {
  const interfaces = {
    wifi: [address("192.168.1.20", "255.255.255.0")],
    other: [address("172.16.5.1", "255.255.240.0")],
    self: [address("127.0.0.1", "255.0.0.0", true)],
  };
  expect(neighborOf("192.168.1.99", interfaces)).toBe("192.168.1.20");
  expect(neighborOf("::ffff:192.168.1.99", interfaces)).toBe("192.168.1.20");
  expect(neighborOf("172.16.15.9", interfaces)).toBe("172.16.5.1");
  for (const ip of ["192.168.2.99", "172.16.16.1", "8.8.8.8", "127.0.0.1"]) {
    expect(neighborOf(ip, interfaces)).toBeUndefined();
  }
  for (const ip of ["", "::1", "fe80::1"]) {
    expect(neighborOf(ip, interfaces)).toBeUndefined();
  }
});

test("answers phones that look for a TV, and nobody else", async () => {
  const dial = "urn:dial-multiscreen-org:service:dial:1";
  const answer = await search(dial);
  expect(answer).toStartWith("HTTP/1.1 200 OK\r\n");
  expect(answer).toContain(`LOCATION: ${url}/device.xml\r\n`);
  expect(answer).toContain(`ST: ${dial}\r\n`);
  expect(await search(`uuid:${ID}`)).not.toBeNull();
  expect(await search("urn:schemas-upnp-org:device:Printer:1")).toBeNull();
});

test("describes itself, and leads to the YouTube app", async () => {
  const device = await fetch(`${url}/device.xml`);
  expect(device.headers.get("application-url")).toBe(`${url}/apps`);
  const text = await device.text();
  expect(text).toContain("<friendlyName>Tom &amp; Jerry&#x27;s TV<");
  expect(text).toContain(`<UDN>uuid:${ID}</UDN>`);
  const app = await fetch(`${url}/apps/YouTube`);
  expect(await app.text()).toContain("<state>running</state>");
  expect((await fetch(`${url}/apps/Netflix`)).status).toBe(404);
});

test("connects a phone, and says so when it can't", async () => {
  launched = [];
  // YouTube's app for Android sends an origin like this.
  const origin = "package:com.google.android.youtube";
  expect((await post({ Origin: origin })).status).toBe(201);
  expect(launched).toEqual(["pairingCode=1&theme=cl"]);
  launchFails = true;
  expect((await post()).status).toBe(503);
  launchFails = false;
});

test("stops the video when Chrome asks", async () => {
  stops = 0;
  const app = await fetch(`${url}/apps/YouTube`);
  expect(await app.text()).toContain('allowStop="true"');
  expect((await stop()).status).toBe(200);
  expect(stops).toBe(1);
});

test("refuses websites, other networks and long messages", async () => {
  launched = [];
  stops = 0;
  for (const Origin of ["https://evil.example", "null", "file://"]) {
    expect((await post({ Origin })).status).toBe(403);
    expect((await stop({ Origin })).status).toBe(403);
  }
  expect((await post({}, "x".repeat(5000))).status).toBe(413);
  interfaces = { test: [address("10.0.0.1", "255.255.255.0")] };
  expect((await post()).status).toBe(403);
  expect((await stop()).status).toBe(403);
  expect((await fetch(`${url}/device.xml`)).status).toBe(403);
  expect(await search("ssdp:all")).toBeNull();
  interfaces = thisPC;
  expect(launched).toEqual([]);
  expect(stops).toBe(0);
});

test("isn't there while Glance isn't on a TV", async () => {
  isOpen = false;
  expect(await search("ssdp:all")).toBeNull();
  expect((await post()).status).toBe(503);
  isOpen = true;
});
