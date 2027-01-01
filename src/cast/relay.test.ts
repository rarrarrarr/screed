import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRelay } from "./relay";

const ME = "127.0.0.1";
let server: Bun.Server<undefined>;
let relay: ReturnType<typeof createRelay>;
let url: string;
/** What the server was sent, and the address each connection asked for. */
let received: string[];
let asked: string[];

beforeEach(() => {
  received = [];
  asked = [];
  // Stands in for screed's server, and is just as strict about who connects.
  server = Bun.serve({
    hostname: ME,
    port: 0, // any free port
    fetch(req, server) {
      const { origin, pathname, search } = new URL(req.url);
      if (pathname !== "/ws") {
        return new Response(`page ${pathname}`, {
          headers: { "Content-Type": "text/html" },
        });
      }
      if (req.headers.get("origin") !== origin) {
        return new Response("", { status: 403 });
      }
      asked.push(pathname + search);
      return server.upgrade(req)
        ? undefined
        : new Response("", { status: 426 });
    },
    websocket: {
      open: (ws) => void ws.send("state"),
      message: (_, data) => void received.push(String(data)),
    },
  });
  relay = createRelay(server.url.origin, 0);
  url = relay.letIn(ME, ME);
});
afterEach(async () => {
  await relay.stop();
  await server.stop(true);
});

const connect = (origin: string) =>
  new Promise<string>((resolve) => {
    const ws = new WebSocket(`${url.replace("http", "ws")}/ws`, {
      // @ts-expect-error Bun allows headers here. The browser types, which the page needs, do not.
      headers: { Origin: origin },
    });
    ws.onmessage = (event) => {
      resolve(String(event.data));
      ws.close();
    };
    ws.onerror = () => resolve("refused");
  });

test("passes on pages and live data to a Chromecast it was told about", async () => {
  const page = await fetch(`${url}/wall`);
  expect(await page.text()).toBe("page /wall");
  expect(page.headers.get("content-type")).toBe("text/html");
  expect(await connect(url)).toBe("state");
});

test("refuses everyone else", async () => {
  relay.shutOut(ME);
  relay.letIn("192.0.2.1", ME);
  const page = await fetch(url);
  expect(page.status).toBe(403);
  expect(await page.text()).not.toContain("page");
  expect(await connect(url)).toBe("refused");
});

test("refuses other websites, and anything but reading", async () => {
  expect(await connect("http://evil.example")).toBe("refused");
  expect((await fetch(url, { method: "POST" })).status).toBe(405);
});

test("says so when the server is off", async () => {
  await server.stop(true);
  expect((await fetch(url)).status).toBe(502);
});

test("knows whether the Chromecast's page is there", async () => {
  expect(relay.hearsFrom(ME)).toBe(false);
  await fetch(url);
  expect(relay.hearsFrom(ME)).toBe(true);
  relay.shutOut(ME);
  expect(relay.hearsFrom(ME)).toBe(false);
});

test("passes on what a page says about its video, and nothing else", async () => {
  const ws = new WebSocket(`${url.replace("http", "ws")}/ws`, {
    // @ts-expect-error Bun allows headers here. The browser types, which the page needs, do not.
    headers: { Origin: url },
  });
  await new Promise((resolve) => (ws.onmessage = resolve));
  expect(asked).toEqual(["/ws?tv"]); // This is how the server knows it's a TV.

  ws.send("hello");
  ws.send(JSON.stringify({ type: "delete", file: "x" }));
  ws.send(JSON.stringify({ type: "ready", extra: "x" }));
  while (received.length === 0) await Bun.sleep(5);
  await Bun.sleep(50);
  expect(received).toEqual(['{"type":"ready"}']);

  const closed = new Promise((resolve) => (ws.onclose = resolve));
  ws.send("x".repeat(5_000)); // longer than any real message
  await closed;
  expect(received).toHaveLength(1);
});
