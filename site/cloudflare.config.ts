// bercail.dev: the Astro site (dist/), plus /install.sh from the latest release's tag.
// www.bercail.dev redirects to it.
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "bercail-site",
    compatibilityDate: "2026-12-10",
    entrypoint: "worker.ts",
    assets: {
      // These patterns match paths, not hosts, so www redirects only if every request reaches worker.ts.
      runWorkerFirst: true,
    },
    domains: ["bercail.dev", "www.bercail.dev"],
    env: {
      ASSETS: bindings.assets(),
    },
  },
});
