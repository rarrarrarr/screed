export type Tv = {
  /** The Chromecast's name, as in Google Home. */
  name: string;
  url: string;
  /** What draws the page: the Chromecast itself, or a hidden Chrome on this PC. */
  via: "dashcast" | "chrome";
  /** For Chrome only. A Chromecast picks its own size. */
  width: number;
  height: number;
  /** When not to start a cast again, because that can turn the TV on. */
  quiet: Quiet | null;
};

/** Minutes since midnight. `to` is earlier than `from` if it's the next day. */
type Quiet = { from: number; to: number };

function readQuiet(text: unknown): Quiet | null {
  const time = "([01]\\d|2[0-3]):([0-5]\\d)";
  const match = String(text).match(new RegExp(`^${time}-${time}$`));
  if (!match) return null;
  const [h1, m1, h2, m2] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
  ];
  const quiet = { from: h1 * 60 + m1, to: h2 * 60 + m2 };
  return quiet.from === quiet.to ? null : quiet;
}

export function isQuiet({ quiet }: Pick<Tv, "quiet">, date: Date) {
  if (!quiet) return false;
  const minute = date.getHours() * 60 + date.getMinutes();
  const { from, to } = quiet;
  return from < to
    ? minute >= from && minute < to
    : minute >= from || minute < to;
}

/** Reads the text of cast.toml. `server` is where paths such as "/wall" are. */
export function readSettings(toml: string, server: string): Tv[] {
  const { tv: tvs } = Bun.TOML.parse(toml) as { tv?: unknown };
  if (!Array.isArray(tvs) || tvs.length === 0) {
    throw new Error("It needs at least one [[tv]].");
  }
  const names = new Set<string>();
  return tvs.map((tv: Record<string, unknown>, i) => {
    const { name, url = "/", via = "dashcast", size, quiet, ...others } = tv;
    if (typeof name !== "string" || name === "") {
      throw new Error(`TV ${i + 1} needs a name.`);
    }
    const wrong = (problem: string) => new Error(`${name}: ${problem}`);
    if (names.has(name)) throw wrong("it's listed twice.");
    names.add(name);

    const unknown = Object.keys(others)[0];
    if (unknown) throw wrong(`there is no setting called "${unknown}".`);

    const full = typeof url === "string" ? URL.parse(url, server) : null;
    if (!full || !/^https?:$/.test(full.protocol)) {
      throw wrong('url must be a path such as "/wall", or a web address.');
    }
    if (via !== "dashcast" && via !== "chrome") {
      throw wrong('via must be "dashcast" or "chrome".');
    }
    if (via === "dashcast") {
      if (size !== undefined) throw wrong('size needs via = "chrome".');
      const isThisPc = /^(localhost|127\..*|\[::1\])$/.test(full.hostname);
      if (isThisPc && full.origin !== server) {
        throw wrong(
          "a page on this PC that isn't screed's needs via = \"chrome\".",
        );
      }
    }
    const [, width, height] =
      String(size ?? "1920x1080").match(/^(\d{3,4})x(\d{3,4})$/) ?? [];
    if (!width || !height) throw wrong('size must look like "1920x1080".');

    const hours = quiet === undefined ? null : readQuiet(quiet);
    if (quiet !== undefined && !hours) {
      throw wrong('quiet must look like "23:00-07:00".');
    }

    return {
      name,
      url: full.href,
      via,
      width: Number(width),
      height: Number(height),
      quiet: hours,
    };
  });
}
