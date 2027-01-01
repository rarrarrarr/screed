// Lets Chromecasts load screed's pages. The server itself accepts only this PC, so
// this passes pages on to the Chromecasts it's told about, and refuses everyone else.
import { LONGEST_MESSAGE, readPlayerMessage } from "../player-message";

/** The page asks again every few seconds if it loses the server, so this is long. */
const SILENT_MS = 60_000;

type Guest = { sockets: number; seenAt: number };
type Link = { guest: Guest; upstream?: WebSocket };

/** `server` is screed's own address, such as "http://127.0.0.1:4321". */
export function createRelay(server: string, port: number) {
  const guests = new Map<string, Guest>();
  const listeners = new Map<string, Bun.Server<Link>>();

  const listenOn = (hostname: string) =>
    Bun.serve<Link>({
      hostname,
      port,
      development: false,
      async fetch(req, listener) {
        const guest = guests.get(listener.requestIP(req)?.address ?? "");
        if (!guest) return new Response("Forbidden", { status: 403 });
        guest.seenAt = Date.now();
        if (req.method !== "GET") {
          return new Response("Only GET works here", { status: 405 });
        }

        const { origin, pathname, search } = new URL(req.url);
        if (pathname === "/ws") {
          // The same rule as the server's: only our own pages may connect.
          if (req.headers.get("origin") !== origin) {
            return new Response("Forbidden", { status: 403 });
          }
          if (listener.upgrade(req, { data: { guest } })) return;
          return new Response("Expected a WebSocket", { status: 426 });
        }
        try {
          const page = await fetch(`${server}${pathname}${search}`);
          const type = page.headers.get("content-type") ?? "";
          return new Response(page.body, {
            status: page.status,
            headers: { "Content-Type": type },
          });
        } catch {
          return new Response("The server isn't running", { status: 502 });
        }
      },
      websocket: {
        maxPayloadLength: LONGEST_MESSAGE,
        open(ws) {
          ws.data.guest.sockets++;
          const upstream = new WebSocket(
            `${server.replace("http", "ws")}/ws?tv`,
            {
              // @ts-expect-error Bun allows headers here. The browser types, which the page needs, do not.
              headers: { Origin: server },
            },
          );
          ws.data.upstream = upstream;
          upstream.onmessage = (event) => ws.send(String(event.data));
          // The page then says it lost the server, and keeps trying.
          upstream.onclose = () => ws.close();
          upstream.onerror = () => ws.close();
        },
        // All that a page can say is how its video is doing.
        message(ws, data) {
          const message = readPlayerMessage(data);
          const { upstream } = ws.data;
          if (message && upstream?.readyState === WebSocket.OPEN) {
            upstream.send(JSON.stringify(message));
          }
        },
        close(ws) {
          ws.data.guest.sockets--;
          ws.data.guest.seenAt = Date.now();
          ws.data.upstream?.close();
        },
      },
    });

  return {
    /** Lets one Chromecast in, through the address of this PC that it can reach. */
    letIn(chromecast: string, thisPc: string) {
      guests.set(chromecast, { sockets: 0, seenAt: 0 });
      const listener = listeners.get(thisPc) ?? listenOn(thisPc);
      listeners.set(thisPc, listener);
      return listener.url.origin;
    },
    shutOut: (chromecast: string) => void guests.delete(chromecast),
    /** Whether its page is connected, or has asked for something lately. */
    hearsFrom(chromecast: string) {
      const guest = guests.get(chromecast);
      if (!guest) return false;
      return guest.sockets > 0 || Date.now() - guest.seenAt < SILENT_MS;
    },
    stop: () =>
      Promise.all(
        [...listeners.values()].map((listener) => listener.stop(true)),
      ),
  };
}
