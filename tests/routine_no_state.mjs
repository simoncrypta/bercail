// Fail only the state rename, after the run line and before inbox publication.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const rename = fs.rename;
fs.rename = (from, to, done) =>
  rename(from, typeof to === "string" && to.endsWith("/state.json") ? `${to}/missing/state.json` : to, done);
syncBuiltinESMExports();
