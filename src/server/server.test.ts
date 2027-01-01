import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { State } from "../types";

let root: string;
let server: ReturnType<typeof start>;
let url: string;

const start = () =>
  Bun.spawn([process.execPath, "server.ts"], {
    cwd: import.meta.dir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: "0", // any free port
      REPOS_ROOT: root,
      HISTORY_FILE: ":memory:",
      LOG_FOLDER: "", // no files
      YOUTUBE_NAME: "", // the same, so tests never open a port or ask YouTube
      WEATHER_LOCATION: "", // wins over .env, so tests never send a real location
    },
    stdout: "pipe",
    stderr: "ignore",
  });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "screed-"));
  server = start();
  let output = "";
  for await (const chunk of server.stdout) {
    output += new TextDecoder().decode(chunk);
    const found = output.match(/Glance: +(http:\S+)/)?.[1];
    if (found) {
      url = found;
      return;
    }
  }
  throw new Error(`The server stopped before it was ready: ${output}`);
}, 20_000);

afterAll(async () => {
  server.kill();
  await server.exited;
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

test("serves each screen", async () => {
  for (const [path, title] of [
    ["", "Glance"],
    ["wall", "Dev wall"],
  ]) {
    const response = await fetch(`${url}${path}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`<title>${title}</title>`);
  }
});

test("listens on this PC only", () => {
  expect(new URL(url).hostname).toBe("127.0.0.1");
});

test("refuses WebSockets from other websites, or with no origin", async () => {
  const other = await fetch(`${url}ws`, {
    headers: { Origin: "http://evil.example" },
  });
  expect(other.status).toBe(403);
  expect((await fetch(`${url}ws`)).status).toBe(403);
});

test("sends the whole state to its own page on connect", async () => {
  const ws = new WebSocket(`${url.replace("http", "ws")}ws`, {
    // @ts-expect-error Bun allows headers here. The browser types, which the page needs, do not.
    headers: { Origin: new URL(url).origin },
  });
  const state = await new Promise<State>((resolve, reject) => {
    ws.onmessage = (event) => resolve(JSON.parse(event.data));
    ws.onerror = () => reject(new Error("The WebSocket was refused"));
  });
  ws.close();
  expect(Object.keys(state).sort()).toEqual([
    "gitHub",
    "isPlayer",
    "pc",
    "pcHistory",
    "repos",
    "video",
    "weather",
    "weatherSetUp",
  ]);
  expect(state.weatherSetUp).toBe(false);
  expect(state.weather).toBeNull();
});

/** A page's connection, and whether the last state said that it's the player. */
async function openPage(path: string) {
  const ws = new WebSocket(`${url.replace("http", "ws")}${path}`, {
    // @ts-expect-error Bun allows headers here. The browser types, which the page needs, do not.
    headers: { Origin: new URL(url).origin },
  });
  let isPlayer: boolean | undefined;
  ws.onmessage = (event) => ({ isPlayer } = JSON.parse(event.data));
  while (isPlayer === undefined) await Bun.sleep(5);
  return {
    ready: () => ws.send(JSON.stringify({ type: "ready" })),
    isPlayer: () => isPlayer,
    close: () => ws.close(),
  };
}

test("one page on a TV plays the video, and another takes over from it", async () => {
  const phone = await openPage("ws");
  const first = await openPage("ws?tv");
  const second = await openPage("ws?tv");
  phone.ready();
  await Bun.sleep(100);
  expect(phone.isPlayer()).toBe(false); // It isn't on a TV.

  first.ready();
  while (!first.isPlayer()) await Bun.sleep(5);
  second.ready();
  await Bun.sleep(100);
  expect(second.isPlayer()).toBe(false);

  first.close();
  while (!second.isPlayer()) await Bun.sleep(5);
  expect(phone.isPlayer()).toBe(false);
  phone.close();
  second.close();
});
