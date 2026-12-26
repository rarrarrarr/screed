import { statfs } from "node:fs/promises";
import { cpus, freemem, totalmem, uptime } from "node:os";
import { log } from "../log";
import type { Network, PcStats } from "../types";
import {
  openGpu,
  openNetwork,
  type GpuUse,
  type NetworkBytes,
} from "./windows";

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

/**
 * Speed between two readings. An adapter that's missing from either one is left out, or
 * plugging it in would look like a huge download. So is one that has started again from 0.
 */
export function networkSpeed(
  before: NetworkBytes,
  after: NetworkBytes,
  ms: number,
): Network | null {
  if (ms <= 0) return null;
  let down = 0;
  let up = 0;
  for (const [adapter, now] of after) {
    const last = before.get(adapter);
    if (!last || now.down < last.down || now.up < last.up) continue;
    down += now.down - last.down;
    up += now.up - last.up;
  }
  const mbps = (bytes: number) => (bytes * 8) / 1000 / ms;
  return { downMbps: mbps(down), upMbps: mbps(up) };
}

/**
 * How busy the busiest part of any GPU is, which is how Task Manager sums one up. The
 * names are like "pid_12_luid_0x0_0x1_phys_0_eng_3_engtype_3D", one per program.
 */
export function busiestGpuPart(use: GpuUse): number | null {
  if (use.length === 0) return null;
  const parts = new Map<string, number>();
  for (const { name, percent } of use) {
    const part = name.replace(/^pid_\d+_/, "");
    parts.set(part, (parts.get(part) ?? 0) + percent);
  }
  return Math.min(100, Math.max(...parts.values()));
}

/**
 * Opens something that only Windows has. If that fails, or a later reading does, the
 * reading is null and the other stats carry on. Only the first failure is logged, because
 * there's a reading every few seconds.
 */
function windowsOnly<T>(name: string, open: () => () => T): () => T | null {
  if (process.platform !== "win32") return () => null;
  let logged = false;
  const orNull = <R>(run: () => R) => {
    try {
      return run();
    } catch (error) {
      if (!logged) log.error(`Can't read the ${name}:`, error);
      logged = true;
      return null;
    }
  };
  const reading = orNull(open);
  return () => (reading ? orNull(reading) : null);
}

const readNetwork = windowsOnly("network", openNetwork);
const readGpu = windowsOnly("GPU", openGpu);

let last = cpuTimes();
let lastNetwork = { time: performance.now(), bytes: readNetwork() };
readGpu(); // GPU use is measured from here.

function networkSinceLast() {
  const now = { time: performance.now(), bytes: readNetwork() };
  const before = lastNetwork;
  lastNetwork = now;
  if (!before.bytes || !now.bytes) return null;
  return networkSpeed(before.bytes, now.bytes, now.time - before.time);
}

/** CPU, GPU and network use are averages since the previous call. */
export async function readPcStats(): Promise<PcStats> {
  const now = cpuTimes();
  const elapsed = now.total - last.total;
  const busy = elapsed > 0 ? 1 - (now.idle - last.idle) / elapsed : 0;
  last = now;

  // The slash matters: on Windows, "C:" alone means the current folder on C.
  const disk = await statfs(`${DISK}/`);
  return {
    cpuPercent: busy * 100,
    gpuPercent: busiestGpuPart(readGpu() ?? []),
    ramUsedGB: (totalmem() - freemem()) / GB,
    ramTotalGB: totalmem() / GB,
    disk: DISK || "Disk",
    diskFreeGB: (disk.bavail * disk.bsize) / GB,
    diskTotalGB: (disk.blocks * disk.bsize) / GB,
    network: networkSinceLast(),
    uptimeSeconds: uptime(),
  };
}
