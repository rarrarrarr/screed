// Opens a page in the real headless Chrome, but never looks for a TV.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPage } from "./headless";

// Starting a browser can take a few seconds on a busy PC.
setDefaultTimeout(30_000);

let profile: string;
beforeAll(async () => {
  profile = await mkdtemp(join(tmpdir(), "screed-cast-"));
});
afterAll(() => rm(profile, { recursive: true, force: true, maxRetries: 10 }));

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0, // any free port
  fetch: () =>
    new Response("<title>Test</title>", {
      headers: { "Content-Type": "text/html" },
    }),
});
afterAll(() => server.stop(true));

const open = (width: number, height: number) =>
  openPage({ name: "None", url: server.url.href, width, height }, profile);

test("the page and the screen are both the TV's size", async () => {
  const page = await open(1280, 720);
  try {
    // Chrome casts no more than the screen's size, whatever the page's size is.
    const { result } = (await page.send("Runtime.evaluate", {
      expression:
        "[innerWidth, innerHeight, screen.width, screen.height].join()",
    })) as { result?: { value: string } };
    expect(result?.value).toBe("1280,720,1280,720");
  } finally {
    await page.close();
  }
  expect(page.isAlive()).toBe(false);
});

test("closes a Chrome left behind by the last run", async () => {
  const left = await open(1280, 720);
  const next = await open(1280, 720);
  try {
    expect(left.isAlive()).toBe(false);
    expect(next.isAlive()).toBe(true);
  } finally {
    await next.close();
  }
});
