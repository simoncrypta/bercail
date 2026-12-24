// The memory free, in KiB, is what the file $FREE_KIB says, of 32 GiB.
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";

os.freemem = () => Number(readFileSync(process.env.FREE_KIB, "utf8")) * 1024;
os.totalmem = () => 32 * 1024 ** 3;
syncBuiltinESMExports();
