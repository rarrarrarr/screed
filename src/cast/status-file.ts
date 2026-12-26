// Keeps a small JSON file that says how each TV is doing, for other programs to read.
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { log } from "../log";
import type { Status } from "./keep-casting";

/** Starts the file straight away, so that one left by a killed cast doesn't last. */
export function createStatusFile(path: string, names: string[]) {
  const unfinished = `${path}.tmp`;
  const statuses = new Map<string, Status>(
    names.map((name) => [
      name,
      { state: "starting", text: "Looking for the Chromecast." },
    ]),
  );
  let saved = "";
  let failing = false;
  let removed = false;

  /** Does nothing if the file is up to date, so call it often to retry a failed one. */
  function save() {
    const tvs = [...statuses].map(([name, status]) => ({ name, ...status }));
    const json = `${JSON.stringify({ tvs }, null, 2)}\n`;
    if (removed || json === saved) return;
    try {
      // Renamed into place, so nobody reads half a file. On Windows that can fail
      // while another program has the old one open.
      writeFileSync(unfinished, json);
      renameSync(unfinished, path);
      saved = json;
      failing = false;
    } catch (error) {
      if (!failing) log.error("Trouble with the status file:", error);
      failing = true;
    }
  }

  save();
  return {
    save,
    set(name: string, status: Status) {
      statuses.set(name, status);
      save();
    },
    /** For good: nothing writes it again. If another program is in the way, call it again. */
    remove() {
      removed = true;
      for (const file of [path, unfinished]) {
        try {
          rmSync(file, { force: true });
        } catch {
          // Whoever reads it has to cope with an old one anyway, as after a kill.
        }
      }
    },
  };
}
