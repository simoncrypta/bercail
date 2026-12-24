// The stand-in for the program that starts the web reader: runs COMMAND, web-reader.json's argv,
// as the holder will (an empty folder, a short environment, the question on stdin), answers
// its searches over the channel, and prints what it sent, its output and its exit as JSON.
// Usage: node tests/web_reader_live.ts FOLDER CALLS COMMAND...
import { spawn } from "node:child_process";
import type { FromReader } from "../bstack/pi/extensions/web-reader.ts";

const [cwd, calls, command, ...args] = process.argv.slice(2) as [string, string, string, ...string[]];
const reader = spawn(command, args, {
  cwd,
  env: { HOME: process.env.HOME, PATH: process.env.PATH, BERCAIL_ROLE: "web-reader", PI_GUARD_COMMANDS: calls },
  stdio: ["pipe", "pipe", "pipe", "ipc"],
});
const sent: FromReader[] = [];
let output = "";
const hung = setTimeout(() => reader.kill("SIGKILL"), 60_000);
reader.on("message", (message: FromReader) => {
  sent.push(message);
  if (message.type === "search") reader.send({ id: message.id, text: `found for ${message.query}` });
});
reader.stdout!.on("data", (chunk) => (output += chunk));
reader.stderr!.on("data", (chunk) => (output += chunk));
reader.on("close", (code) => {
  clearTimeout(hung);
  console.log(JSON.stringify({ sent, code, output }));
});
reader.stdin!.end("Question: what is it?");
