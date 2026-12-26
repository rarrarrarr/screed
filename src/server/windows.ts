// PC stats that Bun has no built-in for, read straight from Windows. That takes a few
// milliseconds, where starting a program such as nvidia-smi every time would take longer
// and could keep a laptop's graphics chip awake.
import { dlopen, ptr, read, toArrayBuffer, type Pointer } from "bun:ffi";

/** Bytes since the network adapter started, by adapter. */
export type NetworkBytes = Map<number, { down: number; up: number }>;

// Where things are in Windows' MIB_IF_ROW2, in bytes.
const ROW_SIZE = 1352;
const ROW_INDEX = 8;
const ROW_FLAGS = 1152;
const ROW_IN_BYTES = 1208;
const ROW_OUT_BYTES = 1280;
const IS_HARDWARE = 1;

/**
 * Counts real adapters only. Virtual ones, such as a VPN's, pass their traffic on to a
 * real one, so it would be counted twice.
 */
export function openNetwork(): () => NetworkBytes {
  const { symbols: ipHelper } = dlopen("iphlpapi.dll", {
    GetIfTable2: { args: ["ptr"], returns: "u32" },
    FreeMibTable: { args: ["ptr"], returns: "void" },
  });

  return () => {
    const out = new BigUint64Array(1);
    const error = ipHelper.GetIfTable2(ptr(out));
    if (error) throw new Error(`GetIfTable2 failed: ${error}`);
    const table = Number(out[0]) as Pointer;
    try {
      const count = read.u32(table, 0);
      const rows = new DataView(
        toArrayBuffer(table, 0, 8 + count * ROW_SIZE),
        8,
      );
      const bytes: NetworkBytes = new Map();
      for (let i = 0; i < count; i++) {
        const row = i * ROW_SIZE;
        if (!(rows.getUint8(row + ROW_FLAGS) & IS_HARDWARE)) continue;
        bytes.set(rows.getUint32(row + ROW_INDEX, true), {
          down: Number(rows.getBigUint64(row + ROW_IN_BYTES, true)),
          up: Number(rows.getBigUint64(row + ROW_OUT_BYTES, true)),
        });
      }
      return bytes;
    } finally {
      ipHelper.FreeMibTable(table);
    }
  };
}

const PDH_FMT_DOUBLE = 0x200;
const PDH_MORE_DATA = 0x800007d2;
const ITEM_SIZE = 24;

/** What each program is using of each part of each GPU, in percent. */
export type GpuUse = { name: string; percent: number }[];

/** Each reading covers the time since the one before, so the first is empty. */
export function openGpu(): () => GpuUse {
  const { symbols: pdh } = dlopen("pdh.dll", {
    PdhOpenQueryW: { args: ["ptr", "u64", "ptr"], returns: "u32" },
    PdhAddEnglishCounterW: {
      args: ["u64", "ptr", "u64", "ptr"],
      returns: "u32",
    },
    PdhCollectQueryData: { args: ["u64"], returns: "u32" },
    PdhGetFormattedCounterArrayW: {
      args: ["u64", "u32", "ptr", "ptr", "ptr"],
      returns: "u32",
    },
  });
  const check = (name: string, error: number) => {
    if (error) throw new Error(`${name} failed: 0x${error.toString(16)}`);
  };

  const query = new BigUint64Array(1);
  check("PdhOpenQueryW", pdh.PdhOpenQueryW(null, 0, ptr(query)));
  const counter = new BigUint64Array(1);
  const path = Buffer.from(
    "\\GPU Engine(*)\\Utilization Percentage\0",
    "utf16le",
  );
  check(
    "PdhAddEnglishCounterW",
    pdh.PdhAddEnglishCounterW(query[0]!, ptr(path), 0, ptr(counter)),
  );

  return () => {
    check("PdhCollectQueryData", pdh.PdhCollectQueryData(query[0]!));
    const size = new Uint32Array(1);
    const count = new Uint32Array(1);
    const format = (into: Pointer | null) =>
      pdh.PdhGetFormattedCounterArrayW(
        counter[0]!,
        PDH_FMT_DOUBLE,
        ptr(size),
        ptr(count),
        into,
      );
    // Asks for the size first. Any other answer means there's nothing to read yet.
    if (format(null) !== PDH_MORE_DATA || !size[0]) return [];
    const items = Buffer.alloc(size[0]);
    const start = ptr(items);
    if (format(start)) return [];

    return Array.from({ length: count[0]! }, (_, i) => {
      const item = i * ITEM_SIZE;
      // The names come after the items, in the same buffer.
      const name = Number(items.readBigUInt64LE(item)) - start;
      let end = name;
      while (items.readUInt16LE(end)) end += 2;
      // 0 and 1 mean the number is good. A program that just started has none yet.
      const good = items.readUInt32LE(item + 8) <= 1;
      return {
        name: items.toString("utf16le", name, end),
        percent: good ? items.readDoubleLE(item + 16) : 0,
      };
    });
  };
}
