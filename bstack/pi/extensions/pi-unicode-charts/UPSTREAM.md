# Upstream

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/f8d64bb900f00d3924931cb63f2f6ae2e0cc3ba1/packages/pi-unicode-charts
- Commit: f8d64bb900f00d3924931cb63f2f6ae2e0cc3ba1 (2026-12-16), package version 0.1.7
- License: MIT, Copyright (c) 2026 Howaboua (LICENSE)
- LICENSE sha256: 33dab7b5d73113e64586e6bfabb483345bf238a085b0b5abb5a6487fdca0565c
- src/chart.ts sha256: c8548956181a5e6508849695b54ab135666d6dc3ba89e931ec09cbab67a8ef95
- patched src/chart.ts sha256: a543ee7967b01298ad26ddde0adc11641828a9a0386f573df9279adac21f34cb
- src/index.ts sha256: 8d1538b9a736f987e5910dd46fb22234a4702cb781a105e2ea71c079d9b94814

`LICENSE` and `src/index.ts` are unchanged. Pi resolves `./chart.js` to `src/chart.ts`.

## Local patch

Two finite values can have an infinite span. A line chart then hangs in
`drawLine`, and the other chart types lose points or show the wrong scale.
We add `if (!Number.isFinite(range)) return [];` just after `const range` in
`renderBars`, `renderSparkline`, `renderBraille` (line and scatter) and
`renderHeatmap`. An empty result tells Pi to leave the fenced source visible.
The pin test checks the patched hash, removes exactly those four lines and
checks the original hash.

To see the four additions against the pin:

```sh
d="$(mktemp -d)"
git clone https://github.com/IgorWarzocha/howaboua-agent-stuff "$d"
git -C "$d" checkout f8d64bb900f00d3924931cb63f2f6ae2e0cc3ba1
diff "$d"/packages/pi-unicode-charts/LICENSE bstack/pi/extensions/pi-unicode-charts/LICENSE
diff "$d"/packages/pi-unicode-charts/src bstack/pi/extensions/pi-unicode-charts/src
```

Upstream moved the package to `pi/extensions/unicode-charts` after this pin.
`lib/deps.json` watches both paths until the next update. Review the diff for
new imports, network calls, shortcuts and prompt changes. Copy all three files,
update `known` and the paths in `lib/deps.json`, and record the upstream hashes
here. Run `bash tests/run.sh tests/pi_unicode_charts.test.ts` on the clean copy.
If upstream handles overflow, drop our patch, its hash and the test's patch
removal step. Otherwise reapply the four guards above with one tab of indent,
record the patched hash, then rerun the tests.
