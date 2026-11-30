import { Layer } from "effect";
import { AgentShell } from "../capabilities.ts";

export const AgentShellPosix = Layer.succeed(
  AgentShell,
  AgentShell.of({ kind: "bash", piTools: ["read", "bash", "edit", "write"], guardFrontend: "bash" }),
);
