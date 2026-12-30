import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TV = "screed's made-up test TV";
const id = createHash("sha256").update(TV).digest("hex").slice(0, 12);

/**
 * Loaded before cast.ts, in place of the parts that talk to a Chromecast. This one is
 * on this PC, and prints what happens to it.
 */
const FAKES = `
  import { existsSync } from "node:fs";
  let session = process.env.FAKE_VIDEO ? "video" : null;
  const fakes = {
    chromecast: {
      findChromecast: async () => "127.0.0.1",
      askShowing: async () =>
        session
          ? { idle: false, app: session === "ours" ? "DashCast" : "YouTube", session }
          : { idle: true },
    },
    dashcast: {
      async openOnChromecast(address, getUrl) {
        console.log("TV: closed", session, "to open the page");
        await fetch(getUrl("127.0.0.1"));
        console.log("TV: page opened");
        return (session = "ours");
      },
      async closeOnChromecast(address, closing) {
        if (closing !== session) return;
        session = null;
        const hasStatus = existsSync(process.env.CAST_FOLDER + "/status.json");
        console.log("Status file:", hasStatus ? "there" : "gone");
        console.log("TV: page closed");
      },
    },
  };
  Bun.plugin({
    name: "fakes",
    setup(build) {
      build.onLoad({ filter: /[\\\\/]cast[\\\\/](chromecast|dashcast)\\.ts$/ }, ({ path }) => ({
        loader: "object",
        exports: fakes[path.match(/(\\w+)\\.ts$/)[1]],
      }));
    },
  });
`;

let folder: string;
let sessionFile: string;
let statusFile: string;
let server: Bun.Server<undefined>;
/** Called for each page that's asked for, before the server answers. */
let onRequest: () => Promise<void> | void;
let program: ReturnType<typeof run> | undefined;

beforeEach(async () => {
  onRequest = () => {};
  folder = await mkdtemp(join(tmpdir(), "screed-"));
  sessionFile = join(folder, "files", `${id}.session`);
  statusFile = join(folder, "files", "status.json");
  await Bun.write(join(folder, "fakes.ts"), FAKES);
  await Bun.write(join(folder, "cast.toml"), `[[tv]]\nname = "${TV}"\n`);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      await onRequest();
      return new Response("page");
    },
  });
});
afterEach(async () => {
  program?.kill();
  await program?.exited;
  await server.stop(true);
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

const run = (...flags: string[]) => start(flags, "");
/** The same, with a video already on the TV. */
const runDuringVideo = (...flags: string[]) => start(flags, "yes");

function start(flags: string[], video: string) {
  const cast = join(import.meta.dir, "cast.ts");
  return Bun.spawn(
    [process.execPath, "--preload", join(folder, "fakes.ts"), cast, ...flags],
    {
      env: {
        ...process.env,
        CAST_FILE: join(folder, "cast.toml"),
        CAST_FOLDER: join(folder, "files"),
        CAST_PORT: "0",
        FAKE_VIDEO: video,
        LOG_FOLDER: "",
        PORT: String(server.port),
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    },
  );
}

/** Reads what the program prints, until it has printed `text` or stopped. */
async function readUntil(
  reader: { read: () => Promise<{ value?: Uint8Array; done: boolean }> },
  text: string,
) {
  const decoder = new TextDecoder();
  let output = "";
  while (!output.includes(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    output += decoder.decode(value, { stream: true });
  }
  return output;
}

test("with --stop-with-stdin, closing standard input takes the page off the TV", async () => {
  program = run("--stop-with-stdin");
  const reader = program.stdout.getReader();
  expect(await readUntil(reader, "Casting.")).toContain("TV: page opened");
  // Only closing it counts, not what's sent.
  program.stdin.write("hello\n");
  await program.stdin.flush();
  await Bun.sleep(500);
  expect(program.exitCode).toBeNull();

  await program.stdin.end();
  const output = await readUntil(reader, "TV: page closed");
  expect(output).toContain("Stopping the casts.");
  expect(output).toContain("TV: page closed");
  expect(await program.exited).toBe(0);
  expect(await Bun.file(sessionFile).exists()).toBe(false);
}, 20_000);

test("without the flag, closing standard input does nothing", async () => {
  program = run();
  await program.stdin.end();
  const reader = program.stdout.getReader();
  expect(await readUntil(reader, "Casting.")).toContain("TV: page opened");
  await Bun.sleep(1_000);
  expect(program.exitCode).toBeNull();
  expect(await Bun.file(sessionFile).exists()).toBe(true);
}, 20_000);

test("says how the TV is doing in a file, until it's told to stop", async () => {
  // As if the last one was killed.
  await Bun.write(statusFile, "old");
  program = run("--stop-with-stdin");
  const reader = program.stdout.getReader();
  await readUntil(reader, "Casting.");
  await Bun.sleep(500);
  expect(await Bun.file(statusFile).json()).toEqual({
    tvs: [{ name: TV, state: "casting", text: "Casting." }],
  });

  await program.stdin.end();
  // Gone before the page is, because closing that takes a while.
  expect(await readUntil(reader, "TV: page closed")).toContain(
    "Status file: gone",
  );
  expect(await program.exited).toBe(0);
  expect(await readdir(join(folder, "files"))).toEqual([]);
}, 20_000);

test("casts even if it can't write the status file", async () => {
  await mkdir(statusFile, { recursive: true }); // A folder is in the way.
  program = run("--stop-with-stdin");
  const reader = program.stdout.getReader();
  expect(await readUntil(reader, "Casting.")).toContain("TV: page opened");
  await program.stdin.end();
  expect(await readUntil(reader, "TV: page closed")).toContain(
    "TV: page closed",
  );
  expect(await program.exited).toBe(0);
}, 20_000);

test("with --take-over, replaces a video", async () => {
  program = runDuringVideo("--take-over");
  const output = await readUntil(program.stdout.getReader(), "Casting.");
  expect(output).toContain("Taking over from YouTube.");
  expect(output).toContain("TV: closed video to open the page");
  expect(await Bun.file(sessionFile).text()).toBe("ours");
}, 20_000);

test("without --take-over, leaves a video alone", async () => {
  program = runDuringVideo("--stop-with-stdin");
  const reader = program.stdout.getReader();
  const waiting = "Showing YouTube. Waiting until it's idle.";
  const output = await readUntil(reader, waiting);
  expect(output).toContain(waiting);
  await program.stdin.end();
  expect(output + (await readUntil(reader, "no such text"))).not.toContain(
    "TV: closed",
  );
  expect(await program.exited).toBe(0);
}, 20_000);

test("told to stop before it takes over, leaves the video alone", async () => {
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  onRequest = () => {
    asked.resolve();
    return answer.promise;
  };
  program = runDuringVideo("--take-over", "--stop-with-stdin");
  const reader = program.stdout.getReader();
  await asked.promise;
  await program.stdin.end();
  await readUntil(reader, "Stopping the casts.");
  answer.resolve();
  expect(await readUntil(reader, "no such text")).not.toContain("TV: closed");
  expect(await program.exited).toBe(0);
}, 20_000);

test("told to stop while it takes over, takes the page off the TV", async () => {
  const answer = Promise.withResolvers<void>();
  let requests = 0;
  // The first is cast's own, to see if the page works. The next is the Chromecast's.
  onRequest = () => (++requests > 1 ? answer.promise : undefined);
  program = runDuringVideo("--take-over", "--stop-with-stdin");
  const reader = program.stdout.getReader();
  await readUntil(reader, "TV: closed video to open the page");
  await program.stdin.end();
  await readUntil(reader, "Stopping the casts.");
  answer.resolve();
  expect(await readUntil(reader, "no such text")).toContain("TV: page closed");
  expect(await program.exited).toBe(0);
  expect(await readdir(join(folder, "files"))).toEqual([]);
}, 20_000);
