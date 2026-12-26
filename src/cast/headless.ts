// Runs Chrome with no window, and casts the page it has open.
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Tv } from "./cast-settings";

const START_MS = 15_000;
const COMMAND_MS = 15_000;
const FIND_TV_MS = 30_000;
const CLOSE_MS = 3_000;

function findChrome() {
  const { env } = process;
  const paths = [
    env.CHROME_PATH,
    ...[env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].map(
      (folder) =>
        folder && join(folder, "Google/Chrome/Application/chrome.exe"),
    ),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
  ];
  const found = paths.find((path) => path && existsSync(path));
  if (!found) throw new Error("Can't find Chrome. Set CHROME_PATH to it.");
  return found;
}

type Result = { errorText?: string };
type Message = {
  id?: number;
  method?: string;
  params?: { sinks?: { name: string }[] };
  result?: Result;
  error?: { message: string };
};

/** Sends commands over Chrome's DevTools connection. */
async function openDevTools(url: string, onEvent: (event: Message) => void) {
  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("Chrome refused the connection"));
  });
  const waiting = new Map<number, { answer: (reply: Message) => void }>();
  let lastId = 0;
  ws.onmessage = (event) => {
    const message: Message = JSON.parse(String(event.data));
    if (message.id === undefined) return onEvent(message);
    waiting.get(message.id)?.answer(message);
    waiting.delete(message.id);
  };
  return {
    ws,
    send: (method: string, params = {}) =>
      new Promise<Result>((resolve, reject) => {
        const id = ++lastId;
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`Chrome didn't answer ${method}`));
        }, COMMAND_MS);
        waiting.set(id, {
          answer({ error, result }) {
            clearTimeout(timer);
            if (error) reject(new Error(`${method}: ${error.message}`));
            else resolve(result ?? {});
          },
        });
        ws.send(JSON.stringify({ id, method, params }));
      }),
  };
}

/** Where Chrome says it's listening: its port, and a path that only it knows. */
async function readActivePort(profile: string) {
  const file = Bun.file(join(profile, "DevToolsActivePort"));
  if (!(await file.exists())) return null;
  const [port, path] = (await file.text()).split("\n");
  return port && path ? { host: `127.0.0.1:${port}`, path } : null;
}

/** Closes a Chrome left behind if this was killed, or it would go on casting unseen. */
async function closeLeftover(profile: string) {
  const active = await readActivePort(profile);
  if (!active) return;
  try {
    const { ws } = await openDevTools(
      `ws://${active.host}${active.path}`,
      () => {},
    );
    const closed = new Promise((resolve) => (ws.onclose = resolve));
    ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    await Promise.race([closed, Bun.sleep(CLOSE_MS)]);
    await Bun.sleep(500); // to let go of its files
  } catch {
    // It's not running, which is normal.
  }
  await rm(join(profile, "DevToolsActivePort"), { force: true });
}

/** Opens the TV's page at the TV's size. `profile` is a folder for Chrome's files. */
export async function openPage(
  tv: Pick<Tv, "name" | "url" | "width" | "height">,
  profile: string,
) {
  await closeLeftover(profile);
  const { width, height } = tv;
  const chrome = Bun.spawn(
    [
      findChrome(),
      "--headless=new",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0", // any free port, on this PC only
      "--no-first-run",
      "--hide-scrollbars",
      // Casting never sends more than the screen's size, and with no window the
      // screen is 800x600 unless set. That is very blurry on a TV.
      `--screen-info={${width}x${height}}`,
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
  );
  let alive = true;
  let tvs: string[] = [];
  chrome.exited.then(() => (alive = false));

  // This is also how to end a cast. Chrome's own command for that, Cast.stopCasting,
  // closes whatever is on the TV, even a video that has replaced the cast.
  const close = async () => {
    alive = false;
    devTools?.send("Browser.close").catch(() => {});
    await Promise.race([chrome.exited, Bun.sleep(CLOSE_MS)]);
    chrome.kill();
    await chrome.exited;
  };

  let devTools: Awaited<ReturnType<typeof openDevTools>> | undefined;
  try {
    const giveUpAt = Date.now() + START_MS;
    let active = null;
    while (!(active = await readActivePort(profile))) {
      if (!alive || Date.now() > giveUpAt)
        throw new Error("Chrome didn't start");
      await Bun.sleep(100);
    }
    const targets = (await (
      await fetch(`http://${active.host}/json/list`)
    ).json()) as { type: string; webSocketDebuggerUrl: string }[];
    const page = targets.find((target) => target.type === "page");
    if (!page) throw new Error("Chrome has no page open");

    devTools = await openDevTools(page.webSocketDebuggerUrl, (event) => {
      if (event.method === "Inspector.targetCrashed") alive = false;
      if (event.method === "Cast.sinksUpdated") {
        tvs = (event.params?.sinks ?? []).map((sink) => sink.name);
      }
    });
    devTools.ws.onclose = () => (alive = false);
    const { send } = devTools;
    await send("Inspector.enable");
    // The window's size includes a frame, even though there's no window to see.
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const { errorText } = await send("Page.navigate", { url: tv.url });
    if (errorText) throw new Error(`Can't open ${tv.url}: ${errorText}`);

    return {
      isAlive: () => alive,
      send,
      close,
      async cast() {
        await send("Cast.enable");
        const giveUpAt = Date.now() + FIND_TV_MS;
        while (!tvs.includes(tv.name)) {
          if (!alive || Date.now() > giveUpAt) {
            throw new Error("Chrome can't find the Chromecast");
          }
          await Bun.sleep(100);
        }
        await send("Cast.startTabMirroring", { sinkName: tv.name });
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
