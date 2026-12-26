import { expect, test } from "bun:test";
import { busiestGpuPart, networkSpeed, readPcStats } from "./pc";

const MB = 1_000_000;

test("network speed is in megabits per second, over every adapter", () => {
  const before = new Map([
    [1, { down: 5 * MB, up: 0 }],
    [2, { down: 100 * MB, up: 7 * MB }],
  ]);
  const after = new Map([
    [1, { down: 10 * MB, up: 1 * MB }],
    [2, { down: 105 * MB, up: 7 * MB }],
  ]);
  expect(networkSpeed(before, after, 5_000)).toEqual({
    downMbps: 16,
    upMbps: 1.6,
  });
});

test("an adapter that was plugged in, unplugged or restarted isn't counted", () => {
  const before = new Map([
    [1, { down: 0, up: 0 }],
    [2, { down: 900 * MB, up: 900 * MB }], // restarts
    [3, { down: 900 * MB, up: 900 * MB }], // unplugged
  ]);
  const after = new Map([
    [1, { down: 1 * MB, up: 1 * MB }],
    [2, { down: 2 * MB, up: 2 * MB }],
    [4, { down: 900 * MB, up: 900 * MB }], // plugged in
  ]);
  expect(networkSpeed(before, after, 1_000)).toEqual({
    downMbps: 8,
    upMbps: 8,
  });
});

test("there's no network speed when no time has passed", () => {
  expect(networkSpeed(new Map(), new Map(), 0)).toBeNull();
});

test("GPU use adds up programs, and takes the busiest part of any GPU", () => {
  const gpu = "luid_0x00000000_0x00000001_phys_0";
  const other = "luid_0x00000000_0x00000002_phys_0";
  expect(
    busiestGpuPart([
      { name: `pid_1_${gpu}_eng_0_engtype_3D`, percent: 20 },
      { name: `pid_2_${gpu}_eng_0_engtype_3D`, percent: 15 },
      { name: `pid_1_${gpu}_eng_1_engtype_Copy`, percent: 25 },
      { name: `pid_1_${other}_eng_0_engtype_3D`, percent: 30 },
    ]),
  ).toBe(35);
  expect(busiestGpuPart([])).toBeNull();
});

test("reads this PC, whatever it has", async () => {
  await Bun.sleep(50);
  const pc = await readPcStats();
  expect(pc.uptimeSeconds).toBeGreaterThan(0);
  if (process.platform === "win32") {
    expect(pc.network!.downMbps).toBeGreaterThanOrEqual(0);
    expect(pc.network!.upMbps).toBeGreaterThanOrEqual(0);
  } else {
    expect(pc.network).toBeNull();
    expect(pc.gpuPercent).toBeNull();
  }
});
