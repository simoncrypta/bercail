// bercail.dev: the Astro site (dist/), plus /install.sh from the latest release's tag.
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "bercail-site",
    compatibilityDate: "2026-12-07",
    entrypoint: "worker.ts",
    assets: {
      runWorkerFirst: ["/install.sh"],
    },
    domains: ["bercail.dev"],
    env: {
      ASSETS: bindings.assets(),
    },
  },
});
