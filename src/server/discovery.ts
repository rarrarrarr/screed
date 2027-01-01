// Lets YouTube apps on the home network find this PC in their list of TVs. The protocol
// is called DIAL: the phone asks the whole network who's there, and then reads a little
// over HTTP from whoever answers.
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { log } from "../log";

const GROUP = "239.255.255.250";
const FIND_PORT = 1900;
const REJOIN_MS = 60_000;
const DIAL = "urn:dial-multiscreen-org";
/** What phones ask for. They can also ask for this PC's own ID. */
const SEARCHES = [
  `${DIAL}:service:dial:1`,
  `${DIAL}:device:dial:1`,
  "upnp:rootdevice",
  "ssdp:all",
];

/** An origin that a browser sends. */
const WEBSITE = /^(https?|file|null|[a-z-]+-extension)\b/i;

type Interfaces = ReturnType<typeof networkInterfaces>;

const toNumber = (ip: string) =>
  ip.split(".").reduce((number, part) => number * 256 + Number(part), 0);

/** This PC's IPv4 addresses, without 127.0.0.1. */
const addresses = (interfaces: Interfaces) =>
  Object.values(interfaces)
    .flatMap((all) => all ?? [])
    .filter(({ family, internal }) => family === "IPv4" && !internal);

/** This PC's address on the same network as `ip`, or undefined if it's from elsewhere. */
export function neighborOf(ip: string, interfaces = networkInterfaces()) {
  const other = ip.replace(/^::ffff:/, "");
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(other)) return undefined;
  return addresses(interfaces).find(({ address, netmask }) => {
    const size = 2 ** 32 - toNumber(netmask);
    const network = (ip: string) => Math.floor(toNumber(ip) / size);
    return network(address) === network(other);
  })?.address;
}

type Options = {
  /** What phones show in their list of TVs. */
  name: string;
  /** A UUID that stays the same, so that phones don't see a new TV each time. */
  id: string;
  port: number;
  /** While this is false, phones don't see this PC. */
  isOpen: () => boolean;
  /** Connects the phone that sent this. Fails if it can't. */
  launch: (data: string) => Promise<unknown>;
  /** Chrome asks for this when someone stops casting. */
  stopVideo: () => Promise<unknown>;
  /** The rest are for tests. */
  hostname?: string;
  findPort?: number;
  interfaces?: () => Interfaces;
};

export function createDiscovery(options: Options) {
  const { id, isOpen, launch, stopVideo, hostname = "0.0.0.0" } = options;
  const { findPort = FIND_PORT, interfaces = networkInterfaces } = options;
  const name = Bun.escapeHTML(options.name);

  const device = `<root xmlns="urn:schemas-upnp-org:device-1-0">
<specVersion><major>1</major><minor>0</minor></specVersion>
<device>
<deviceType>${DIAL}:device:dial:1</deviceType>
<friendlyName>${name}</friendlyName>
<manufacturer>screed</manufacturer>
<modelName>${name}</modelName>
<UDN>uuid:${id}</UDN>
<serviceList><service>
<serviceType>${DIAL}:service:dial:1</serviceType>
<serviceId>${DIAL}:serviceId:dial</serviceId>
<controlURL>/none</controlURL><eventSubURL>/none</eventSubURL><SCPDURL>/none</SCPDURL>
</service></serviceList>
</device>
</root>`;
  const app = `<service xmlns="${DIAL}:schemas:dial" dialVer="1.7">
<name>YouTube</name>
<options allowStop="true"/>
<state>running</state>
<link rel="run" href="run"/>
</service>`;
  const xml = (body: string, headers = {}) =>
    new Response(`<?xml version="1.0" encoding="utf-8"?>\n${body}`, {
      headers: { "Content-Type": "text/xml; charset=utf-8", ...headers },
    });

  const server = Bun.serve({
    hostname,
    port: options.port,
    development: false,
    maxRequestBodySize: 4096,
    async fetch(req, server) {
      const from = server.requestIP(req)?.address ?? "";
      const me = neighborOf(from, interfaces());
      // Only devices on this PC's own networks, and never a website that someone there has
      // open. YouTube's app for Android sends an origin too, but not one of these.
      if (!me || WEBSITE.test(req.headers.get("origin") ?? "")) {
        return new Response("Forbidden", { status: 403 });
      }
      if (!isOpen()) return new Response("Not on the TV", { status: 503 });

      const call = `${req.method} ${new URL(req.url).pathname}`;
      if (call === "GET /device.xml") {
        return xml(device, {
          "Application-URL": `http://${me}:${server.port}/apps`,
        });
      }
      if (call === "GET /apps/YouTube") return xml(app);
      if (call === "POST /apps/YouTube") {
        try {
          await launch(await req.text());
        } catch (error) {
          log.error("A phone couldn't connect:", error);
          return new Response("Couldn't connect", { status: 503 });
        }
        return new Response("", {
          status: 201,
          headers: {
            Location: `http://${me}:${server.port}/apps/YouTube/run`,
          },
        });
      }
      if (call === "DELETE /apps/YouTube/run") {
        await stopVideo();
        return new Response("");
      }
      return new Response("Not found", { status: 404 });
    },
  });

  const socket = createSocket({ type: "udp4", reuseAddr: true });
  // Nothing else stops working without it, so this mustn't end the program.
  socket.on("error", (error) => log.error("Phones can't find Glance:", error));
  socket.on("message", (packet, from) => {
    const text = packet.toString("latin1");
    const target = text.match(/^ST:\s*(.+?)\s*$/im)?.[1];
    if (!isOpen() || !text.startsWith("M-SEARCH") || !target) return;
    if (target !== `uuid:${id}` && !SEARCHES.includes(target)) return;
    const me = neighborOf(from.address, interfaces());
    if (!me) return;
    const answer = [
      "HTTP/1.1 200 OK",
      `LOCATION: http://${me}:${server.port}/device.xml`,
      "CACHE-CONTROL: max-age=1800",
      "EXT:",
      "SERVER: screed/1.0 UPnP/1.1",
      `USN: uuid:${id}::${target}`,
      `ST: ${target}`,
      "",
      "",
    ].join("\r\n");
    // The phone asks again every few seconds, so a lost answer doesn't matter.
    socket.send(answer, from.port, from.address, () => {});
  });

  /** Listens on every network that this PC is on now. */
  function join() {
    for (const { address } of addresses(interfaces())) {
      try {
        socket.addMembership(GROUP, address);
      } catch {
        // It's already listening there, or that network can't do this.
      }
    }
  }
  const listening = Promise.withResolvers<number>();
  // Again now and then, because a laptop changes networks.
  const rejoin = setInterval(join, REJOIN_MS);
  socket.bind(findPort, hostname, () => {
    join();
    listening.resolve(socket.address().port);
  });

  return {
    port: server.port!,
    /** The port for finding it, once it's listening. */
    findPort: listening.promise,
    async stop() {
      clearInterval(rejoin);
      socket.close();
      await server.stop(true);
    },
  };
}
