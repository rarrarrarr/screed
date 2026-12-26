import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const TV = "screed's made-up test TV";
const id = createHash("sha256").update(TV).digest("hex").slice(0, 12);
const sessionFile = resolve(import.meta.dir, "../../.cast", `${id}.session`);

/**
 * Loaded before cast.ts, in place of the parts that talk to a Chromecast. This one is
 * on this PC, and prints what happens to it.
 */
const FAKES = `
  let session = null;
  const fakes = {
    chromecast: {
      findChromecast: async () => "127.0.0.1",
      askShowing: async () =>
        session ? { idle: false, app: "DashCast", session } : { idle: true },
    },
    dashcast: {
      async openOnChromecast(address, getUrl) {
        await fetch(getUrl("127.0.0.1"));
        console.log("TV: page opened");
        return (session = "ours");
      },
      async closeOnChromecast(address, closing) {
        if (closing !== session) return;
        session = null;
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
let server: Bun.Server<undefined>;
let program: ReturnType<typeof run> | undefined;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "screed-"));
  await Bun.write(join(folder, "fakes.ts"), FAKES);
  await Bun.write(join(folder, "cast.toml"), `[[tv]]\nname = "${TV}"\n`);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("page"),
  });
});
afterEach(async () => {
  program?.kill();
  await program?.exited;
  await server.stop(true);
  await rm(sessionFile, { force: true });
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

function run(...flags: string[]) {
  const cast = join(import.meta.dir, "cast.ts");
  return Bun.spawn(
    [process.execPath, "--preload", join(folder, "fakes.ts"), cast, ...flags],
    {
      env: {
        ...process.env,
        CAST_FILE: join(folder, "cast.toml"),
        CAST_PORT: "0",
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
