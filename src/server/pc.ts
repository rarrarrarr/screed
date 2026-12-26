import { statfs } from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";
import type { PcStats } from "../types";

const GB = 2 ** 30;
const DISK = process.env.SystemDrive ?? "";

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

let last = cpuTimes();

/** CPU use is the average since the previous call. */
export async function readPcStats(): Promise<PcStats> {
  const now = cpuTimes();
  const elapsed = now.total - last.total;
  const busy = elapsed > 0 ? 1 - (now.idle - last.idle) / elapsed : 0;
  last = now;

  // The slash matters: on Windows, "C:" alone means the current folder on C.
  const disk = await statfs(`${DISK}/`);
  return {
    cpuPercent: busy * 100,
    ramUsedGB: (totalmem() - freemem()) / GB,
    ramTotalGB: totalmem() / GB,
    disk: DISK || "Disk",
    diskFreeGB: (disk.bavail * disk.bsize) / GB,
    diskTotalGB: (disk.blocks * disk.bsize) / GB,
  };
}
