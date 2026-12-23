# Upstream

- Source: https://www.npmjs.com/package/@mdream/js, built from https://github.com/harlan-zw/mdream (packages/js)
- Version: 2.3.0
- Published: 2026-12-15
- Tarball integrity: sha512-qhX5U+zX3BaB13xWHW5FvXKN14pfgrkeB2Num2YxK0ILsd/Qs/SobGcm2S5fAl/noNCaOlApEjDTjAMJtLUH7g==
- License: MIT, Copyright (c) 2025 Harlan Wilton (LICENSE.md)

`dist/` and `LICENSE.md` are the package's, byte for byte: what `index.mjs` and
`plugins.mjs` import, and their types. The rest of the package (its CLI, which has the
only two dependencies, and the text, HTML and splitter outputs) is left out.
`../web-fetch.ts` imports it. Pi loads a bercail extension from a folder with no
`node_modules`, so a copy needs no install step and no network.

To check the copy, or move it to a newer version:

```sh
d="$(mktemp -d)"
(cd "$d" && npm pack @mdream/js@<version> && tar xzf ./*.tgz)
(cd bstack/pi/extensions/mdream && find dist -type f -exec cmp {} "$d/package/{}" \;)
cmp "$d/package/LICENSE.md" bstack/pi/extensions/mdream/LICENSE.md
```

`npm pack` checks the tarball against npm's integrity. For a newer version, follow the
imports from `dist/index.mjs` and `dist/plugins.mjs`: a chunk with a new name also goes in
`BSTACK_PI_WEB_FETCH` (`lib/bstack.sh`) and `src/commands/doctor.ts`. Read the diff for a new
import or a network call, then update this file and `known` in `lib/deps.json`;
`tests/web_fetch.test.ts` checks that they agree.

## sha256

```
acb3ee97943d7eefb61cbb43f6f98096ffda69fe40d5ba4258af4f1db1ab390b  dist/_chunks/const.mjs
6d0163bf286a1448e2e213ad4388668ad06ff8164eb2606e2ca1e7cf0b235704  dist/_chunks/extraction.d.mts
83be1adfbc1462b38bb648a4a150a8a2dbc8950818f519befc152709d840e3b0  dist/_chunks/markdown-processor.mjs
f405c102cfbedbe18b4ab4baee79dfc80225eb9a41c42a59c77dfaf0629fd7dd  dist/_chunks/parse.mjs
62063b8857452e857c6c9fba92f6cc165b2a6cdc8efe2f778815d2ab01e4eaf0  dist/_chunks/plugin.mjs
4ace215613ce5a2729e218630e122c2aededbfe1a2d96a627e28292b379f12ee  dist/_chunks/src.mjs
e5e4b6de9906d34b1f0ae2c4d7f3273ec4045044c5d1b4a507d3dd4c0d94977d  dist/_chunks/tag-overrides.mjs
08654c984e6709fd639d0d9ccb9402ce662e867f4ab31b867a0e6cfc64eb2da4  dist/_chunks/tailwind.mjs
b8ace108e1c4ff353192bf0057121ab57a2f8a78954d04e50b28ba2a9c673dea  dist/_chunks/types.d.mts
392eaa4860a8b400307eccbb35d0004186b41a6ce1a60ba7084ed5c5157b54f7  dist/_chunks/url.mjs
92183c55ee3b26d0939b8c6eec2b4d645c2bfa1dd6bd27e03ecd72a3e6194133  dist/index.d.mts
ec93dfc02ac25e3b8158f719c9a8f85dc8643f9adb270fb678661c4a21034bea  dist/index.mjs
8f55a104fa6c3aeff123bbb62cae9a10a9f867bee276e135c2ba572712819523  dist/plugins.d.mts
4b00473dbb2940436549d5f4e21fd37d02c00c0f8d90f342de54d53dd70f30c5  dist/plugins.mjs
```
