// The compiled bercail's stricter lint (tests/lint.sh): Cloudflare's preset on
// src/ alone, on top of the root config's pass. The rest of the repo predates it.
import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "Date",
          property: "now",
          message: "Use Clock.currentTimeMillis so TestClock can drive deadlines.",
        },
      ],
    },
    options: { typeAware: true, typeCheck: true },
  },
});
