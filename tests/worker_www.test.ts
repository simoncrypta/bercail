// www.bercail.dev redirects to bercail.dev, which keeps serving the site and
// install.sh itself. No network: fetch and the assets binding are stand-ins.
import { beforeEach, expect, test, vi } from "vite-plus/test";
import worker from "../site/worker.ts";

const env = { ASSETS: { fetch: async (request: Request) => new Response(`asset ${request.url}`) } };

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: string | URL) =>
    String(input).endsWith("/releases/latest")
      ? new Response(null, {
          status: 302,
          headers: { Location: "https://github.com/simoncrypta/bercail/releases/tag/v0.13.0" },
        })
      : new Response('BERCAIL_RELEASE=""\n'),
  );
});

test.each([
  ["the root", "https://www.bercail.dev/", "https://bercail.dev/"],
  ["a path and query", "https://www.bercail.dev/install.sh?a=1&b=%20c", "https://bercail.dev/install.sh?a=1&b=%20c"],
  ["plain http", "http://www.bercail.dev/docs", "https://bercail.dev/docs"],
  ["a path that looks like a host", "https://www.bercail.dev//evil.example/x", "https://bercail.dev//evil.example/x"],
])("www redirects %s to bercail.dev", async (_name, from, to) => {
  const res = await worker.fetch(new Request(from), env);
  expect(res.status).toBe(301);
  expect(res.headers.get("Location")).toBe(to);
});

test("bercail.dev serves the site itself", async () => {
  const res = await worker.fetch(new Request("https://bercail.dev/?a=1"), env);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("asset https://bercail.dev/?a=1");
});

test.each(["bercail.dev", "setup.simoncrypta.dev"])("%s serves install.sh itself", async (host) => {
  const res = await worker.fetch(new Request(`https://${host}/install.sh`), env);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('BERCAIL_RELEASE="v0.13.0"\n');
});
