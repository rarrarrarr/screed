// Has a Chromecast open a web page itself, with DashCast: a free, open source app for
// showing dashboards. See https://github.com/madmod/dashcast.
import { type App, askShowing, connectTo, RECEIVER } from "./chromecast";

const APP_ID = "84912283";
const NAMESPACE = "urn:x-cast:com.madmod.dashcast";
const START_MS = 25_000;
const STOP_MS = 3_000;

async function until(done: () => boolean, ms: number) {
  for (const end = Date.now() + ms; !done(); await Bun.sleep(100)) {
    if (Date.now() > end) return false;
  }
  return true;
}

/**
 * Replaces whatever is on the TV with a page, and returns the app's session.
 * `getUrl` gets the address of this PC that the Chromecast can reach.
 */
export async function openOnChromecast(
  address: string,
  getUrl: (thisPc: string) => string,
) {
  let app: App | undefined;
  let refused = false;
  const chromecast = await connectTo(address, (message) => {
    if (message.type === "LAUNCH_ERROR") refused = true;
    if (message.type !== "RECEIVER_STATUS") return;
    app = message.status?.applications?.find((app) => app.appId === APP_ID);
  });
  try {
    chromecast.send(RECEIVER, { type: "LAUNCH", appId: APP_ID, requestId: 1 });
    const isReady = () =>
      app?.namespaces?.some(({ name }) => name === NAMESPACE) ?? false;
    await until(() => refused || isReady(), START_MS);
    if (!app || !isReady()) throw new Error("DashCast didn't start.");

    const { sessionId, transportId } = app;
    chromecast.connect(transportId);
    await Bun.sleep(1_000); // It isn't listening until a moment after it says so.
    // `force` opens the page in place of DashCast. Otherwise it goes in a frame,
    // where the browser blocks pages from a plain http address like this PC's.
    chromecast.send(
      NAMESPACE,
      {
        url: getUrl(chromecast.thisPc),
        force: true,
        reload: false,
        reload_time: 0,
      },
      transportId,
    );
    await Bun.sleep(1_500); // DashCast waits a second before it goes there.
    return sessionId;
  } finally {
    chromecast.close();
  }
}

/** Closes the app, but only if it's still the one on the TV. */
export async function closeOnChromecast(address: string, session: string) {
  const showing = await askShowing(address);
  if (!showing || showing.idle || showing.session !== session) return;
  let stopped = false;
  const chromecast = await connectTo(address, (message) => {
    const apps = message.status?.applications ?? [];
    if (message.type === "RECEIVER_STATUS") {
      stopped = !apps.some((app) => app.sessionId === session);
    }
  });
  chromecast.send(RECEIVER, { type: "STOP", sessionId: session, requestId: 1 });
  await until(() => stopped, STOP_MS);
  chromecast.close();
}
