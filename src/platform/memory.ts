import { freemem, totalmem } from "node:os";
import { Effect } from "effect";

// Memory a new program could take, and all of it, in bytes. Linux and Windows
// count what the kernel can reclaim as free (MemAvailable); macOS counts only
// free pages, so it reads low there.
export const nodeMemory = Effect.sync(() => ({ free: freemem(), total: totalmem() }));
