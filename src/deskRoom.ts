// How many desks the memory free leaves room for: dispatch's Low memory warning,
// and the night and issues routines (lib/routine/ready/common.sh).
import type { Memory } from "./platform/capabilities.ts";

// A starting point, not a measured line: with less free, a new desk, its
// builder and judge and its test runs can push the machine into swap, where
// systemd-oomd ends the one cgroup that holds every Herdr terminal, Shep and
// every desk with it (bercail-fcaz).
const LOW_MEMORY = 4 * 1024 ** 3;
// A desk with its builder and judge at work: 246 to 623 MB each, measured on
// 2026-12-24 with what they were running then.
const DESK = 1.5 * 1024 ** 3;
const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

// The figures when memory is too low for another desk, else undefined.
export const lowMemory = ({ free, total }: Memory) =>
  free >= LOW_MEMORY ? undefined : `${gib(free)} free of ${gib(total)}, under ${gib(LOW_MEMORY)}`;

// Desks to start one after the other, each with the memory above it.
export const deskRoom = (memory: Memory) =>
  memory.freePagesOnly ? 1 : lowMemory(memory) === undefined ? 1 + Math.floor((memory.free - LOW_MEMORY) / DESK) : 0;
