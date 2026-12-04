import { homedir } from "node:os";
import { posix } from "node:path";
import { Config, Effect, Layer } from "effect";
import { Paths } from "../capabilities.ts";

// The folders lib/common.sh and lib/scratch.sh use, so bash and TS agree.
export const PathsPosix = Layer.effect(
  Paths,
  Effect.gen(function* () {
    const home = yield* Config.String("HOME").pipe(Config.withDefault(homedir()));
    // lib/bstack.sh's ${XDG_STATE_HOME:-$HOME/.local/state}, as written; state normalizes it.
    const xdgState = yield* Config.String("XDG_STATE_HOME").pipe(Config.withDefault(`${home}/.local/state`));
    const cache = yield* Config.String("XDG_CACHE_HOME").pipe(Config.withDefault(posix.join(home, ".cache")));
    // lib/common.sh's ${HERDR_APP_CONFIG_DIR:-$HOME/.config/herdr-app} (Config
    // takes an empty one as unset), joined as bash joins it: a .. after a link
    // must reach the kernel unresolved.
    const herdr = yield* Config.String("HERDR_APP_CONFIG_DIR").pipe(Config.withDefault(`${home}/.config/herdr-app`));
    // lib/doctor.sh's ${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}.
    const pi = yield* Config.String("PI_CODING_AGENT_DIR").pipe(Config.withDefault(`${home}/.pi/agent`));
    // lib/bstack.sh's ${XDG_CONFIG_HOME:-$HOME/.config}, appended as written.
    const xdg = yield* Config.String("XDG_CONFIG_HOME").pipe(Config.withDefault(`${home}/.config`));
    return Paths.of({
      // Append child names without resolving .. before the kernel follows links.
      join: (...parts) => parts.join("/"),
      home,
      config: `${home}/.config/bercail`,
      configFile: `${home}/.config/bercail/config.toml`,
      data: `${home}/.local/share/bercail`,
      state: posix.join(xdgState, "bercail"),
      cache: posix.join(cache, "bercail"),
      worktrunkHelper: posix.join(home, ".config/worktrunk/herdr-layout.sh"),
      herdrApp: herdr,
      piAgent: pi,
      herdrTemplates: `${xdg}/herdr-core/templates`,
      bstackState: `${xdgState}/bercail`,
      // lib/common.sh's AGENTS_SKILLS_DIR.
      agentSkills: `${home}/.agents/skills`,
    });
  }),
);
