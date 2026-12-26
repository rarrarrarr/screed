// Finds a Chromecast on the network, connects to it, and asks what it's showing.
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { connect } from "node:tls";

const FIND_MS = 3_000;
const ANSWER_MS = 5_000;
const TXT = 16;

/** What's on the TV. `idle` is the Chromecast's own screen, with the photos. */
export type Showing =
  { idle: true } | { idle: false; app: string; session: string };

/** An mDNS question: which Chromecasts are there? Asks for answers sent to us alone. */
const QUESTION = Buffer.concat([
  Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
  ...["_googlecast", "_tcp", "local", ""].map((label) =>
    Buffer.from([label.length, ...Buffer.from(label)]),
  ),
  Buffer.from([0, 12, 0x80, 1]),
]);

/** The Chromecast's name in an mDNS answer, or null if it isn't there. */
export function readName(packet: Buffer): string | null {
  let at = 12;
  const skipLabels = () => {
    for (;;) {
      const length = packet.readUInt8(at);
      at += length >= 0xc0 ? 2 : length + 1;
      if (length === 0 || length >= 0xc0) return;
    }
  };
  try {
    for (let left = packet.readUInt16BE(4); left > 0; left--) {
      skipLabels();
      at += 4;
    }
    const records =
      packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
    for (let left = records; left > 0; left--) {
      skipLabels();
      const type = packet.readUInt16BE(at);
      const end = at + 10 + packet.readUInt16BE(at + 8);
      at += 10;
      while (type === TXT && at < end) {
        const length = packet.readUInt8(at);
        const text = packet.toString("utf8", at + 1, at + 1 + length);
        if (text.startsWith("fn=")) return text.slice(3);
        at += length + 1;
      }
      at = end;
    }
  } catch {
    // Cut short, or not an mDNS answer.
  }
  return null;
}

/** The address of the Chromecast with this name, or null if it doesn't answer. */
export function findChromecast(name: string): Promise<string | null> {
  return new Promise((resolve) => {
    // Asks on every network, because a PC can have several (Wi-Fi, virtual ones),
    // and the system would pick only one of them.
    const addresses = Object.values(networkInterfaces())
      .flatMap((all) => all ?? [])
      .filter((a) => a.family === "IPv4" && !a.internal)
      .map((a) => a.address);
    const sockets = addresses.map((address) => {
      const socket = createSocket("udp4");
      const ask = () => socket.send(QUESTION, 5353, "224.0.0.251", () => {});
      socket.on("error", () => {}); // That network is down. The others may not be.
      socket.on("message", (packet, from) => {
        if (readName(packet) === name) finish(from.address);
      });
      socket.bind(0, address, () => {
        try {
          socket.setMulticastInterface(address);
        } catch {
          return;
        }
        ask();
        again.push(setTimeout(ask, 1_000)); // in case the first one gets lost
      });
      return socket;
    });
    const again: Timer[] = [];
    const timer = setTimeout(() => finish(null), FIND_MS);
    let finished = false;
    function finish(address: string | null) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      again.forEach(clearTimeout);
      for (const socket of sockets) socket.close();
      resolve(address);
    }
  });
}

// Cast messages are protocol buffers with six fields, each after its length.

function varint(n: number) {
  const bytes = [];
  for (; n > 127; n >>>= 7) bytes.push((n & 127) | 128);
  return Buffer.from([...bytes, n]);
}

export function encode(namespace: string, payload: object, to = "receiver-0") {
  const text = (field: number, value: string) => {
    const bytes = Buffer.from(value);
    return [varint((field << 3) | 2), varint(bytes.length), bytes];
  };
  const body = Buffer.concat([
    Buffer.from([1 << 3, 0]), // protocol version
    ...text(2, "sender-0"),
    ...text(3, to),
    ...text(4, namespace),
    Buffer.from([5 << 3, 0]), // the payload is text
    ...text(6, JSON.stringify(payload)),
  ]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

/** Takes the whole messages off the front. `rest` is the start of the next one. */
export function decode(data: Buffer) {
  const payloads: unknown[] = [];
  let start = 0;
  while (data.length >= start + 4) {
    const end = start + 4 + data.readUInt32BE(start);
    if (data.length < end) break;
    let at = start + 4;
    const number = () => {
      let value = 0;
      for (let shift = 0; ; shift += 7) {
        const byte = data.readUInt8(at++);
        value |= (byte & 127) << shift;
        if (byte < 128) return value;
      }
    };
    while (at < end) {
      const tag = number();
      const value = number(); // for text, its length
      if ((tag & 7) !== 2) continue;
      if (tag >> 3 === 6) {
        payloads.push(JSON.parse(data.toString("utf8", at, at + value)));
      }
      at += value;
    }
    start = end;
  }
  return { payloads, rest: data.subarray(start) };
}

export type App = {
  appId: string;
  displayName: string;
  sessionId: string;
  /** Where to send messages meant for the app itself. */
  transportId: string;
  isIdleScreen?: boolean;
  namespaces?: { name: string }[];
};

type Message = { type: string; status?: { applications?: App[] } };

export function readShowing(message: Message): Showing {
  const app = message.status?.applications?.find((app) => !app.isIdleScreen);
  return app
    ? { idle: false, app: app.displayName, session: app.sessionId }
    : { idle: true };
}

const BASE = "urn:x-cast:com.google.cast";
export const RECEIVER = `${BASE}.receiver`;

/** Connects to a Chromecast, and passes on every message from it. */
export async function connectTo(
  address: string,
  onMessage: (message: Message) => void,
) {
  // Chromecasts sign their own certificates, so there is nothing to check them
  // against. Nothing private is sent.
  const socket = connect({
    host: address,
    port: 8009,
    rejectUnauthorized: false,
  });
  const send = (namespace: string, payload: object, to?: string) =>
    void socket.write(encode(namespace, payload, to));
  let data = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    try {
      const { payloads, rest } = decode(Buffer.concat([data, chunk]));
      data = Buffer.from(rest);
      for (const message of payloads as Message[]) {
        // It hangs up on anyone who doesn't answer these.
        if (message.type === "PING")
          send(`${BASE}.tp.heartbeat`, { type: "PONG" });
        else onMessage(message);
      }
    } catch {
      socket.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => {
    const fail = () => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error("The Chromecast doesn't answer."));
    };
    const timer = setTimeout(fail, ANSWER_MS);
    socket.on("error", fail);
    socket.on("secureConnect", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  const connectApp = (to?: string) =>
    send(`${BASE}.tp.connection`, { type: "CONNECT" }, to);
  connectApp();
  return {
    /** The address of this PC on the Chromecast's network. */
    thisPc: socket.localAddress ?? "",
    /** Needed once for each app, before sending it anything. */
    connect: connectApp,
    send,
    close: () => void socket.destroy(),
  };
}

/** What the Chromecast is showing, or null if it doesn't answer. */
export async function askShowing(address: string): Promise<Showing | null> {
  const answer = Promise.withResolvers<Showing | null>();
  try {
    const chromecast = await connectTo(address, (message) => {
      if (message.type === "RECEIVER_STATUS") {
        answer.resolve(readShowing(message));
      }
    });
    chromecast.send(RECEIVER, { type: "GET_STATUS", requestId: 1 });
    const timer = setTimeout(() => answer.resolve(null), ANSWER_MS);
    const showing = await answer.promise;
    clearTimeout(timer);
    chromecast.close();
    return showing;
  } catch {
    return null;
  }
}
