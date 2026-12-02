# Upstream

- Source: https://github.com/cursor/plugins/tree/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack/skills/statechart
- Commit: eb55343ae3a4756eb49fee9367d1e870992414b4 (2026-11-30)
- License: MIT, Copyright (c) 2026 Lauren Tan (LICENSE, from pstack/LICENSE)

Every file under `scripts/` and `references/` is upstream's, byte for byte, except
bercail's four scripts below. `SKILL.upstream.md` is upstream's SKILL.md. Left out:
`scripts/test/`, upstream's own suite and its 3.7 MB corpus, which also needs
fast-check, Java and TLC.

bercail's own files:

- `SKILL.md`: the same instructions for Pi and bstack (what changed is listed at its end).
- `scripts/statechart-bstack`: runs upstream's command on tla-ts (or on TLC when
  `TLA2TOOLS` and `JAVA` are both set), and a `.lean` file on the Lean that
  bercail installed (`LEAN_SYSROOT`), with a time bound, and never installs
  either. It writes `chart.pi.md`, and its `graph` mode writes the state graph
  as JSON for a replay on real code.
- `scripts/tla-ts-java`: the `java` upstream's command calls, running tla-ts as TLC 1.7.4.
- `scripts/pi-chart.mjs`: `chart.mmd` as a post for Pi's chat.
- `scripts/graph.ts`: the graph, read with upstream's own config and dot parsers.

To check the copy, or move it to a newer commit, compare it with upstream:

```sh
d="$(mktemp -d)"
git clone --filter=blob:none https://github.com/cursor/plugins "$d"
git -C "$d" checkout <commit>
diff -r --exclude=test "$d"/pstack/skills/statechart/scripts skills/statechart/scripts
diff -r "$d"/pstack/skills/statechart/references skills/statechart/references
```

The only differences are bercail's four scripts. A newer commit is copied in whole,
`SKILL.upstream.md` with it. Then update `SKILL.md`, the commit here and in
`lib/deps.json`, the sha256s below (`sha256sum` run in `skills/statechart` on each
upstream file), and rerun each `tests/statechart/*/check.sh`. When upstream
supports another Lean (`SUPPORTED_LEAN` in `scripts/lean/ir.ts`), set `known`
for `lean` in `lib/deps.json` to it. Upstream's suite
runs from its own checkout (`cd pstack/skills/statechart/scripts && npm test`).

The sha256 of each upstream file at the commit, as `sha256sum` writes it from
`skills/statechart`. `tests/statechart.bats` fails when a file differs from its
sum, or when a file that is not bercail's has none:

```
bc957ca6bee02792566a1a028d105e02e247c6e77cf057061674273da77b200e  LICENSE
2797da48cd8378b4667fca315d535f21340872763934db950b120ebb578f9e47  SKILL.upstream.md
bc96fbf39d013fd8f580fba0a3a4edd49e939bf7e9c03f4f045cb6d13d897f84  references/render.md
aea4d8766d214e7fa08f4881f1037319655e75eb56652e1b6d5d4f13a162e3e1  scripts/backends/cfg.ts
ce293d34ce3928d93329bd6d1a889d5722620008dae4339add79ef226c3f9b88  scripts/backends/mermaid.ts
e2bedb855eb3806ec3fe7a7bfa49baa309fb4cf0da425b5fe1e0686268ce255a  scripts/backends/plain-text.ts
730b4048578ab0468e1581f16fec60b246e321161effb68e481efb373f0f2501  scripts/backends/report.ts
5eeab1e755f20a2c83b408c6503fdc9c6b10c971d8dedad3f912bd15f9763daf  scripts/frontends/config.ts
cd2e681ff58c759ddeaa17c2f3d4af1f0c3e71273566be555187b5d0e7767dac  scripts/frontends/dot.ts
eb0120e61a4004a435c7b7c46916da9dc8b2fa8696ed0d3eb64dc953fed3ab11  scripts/frontends/marks.ts
36bfc6fb3ffa86897661efb2aa67bd95b55a4da9a3e952831f6e0668826b4b92  scripts/frontends/messages.ts
450cdfc8d0577a96818ca3697efebbbf70b530a4ba7e3eee03cf1ba8d3f1a0fd  scripts/frontends/spec.ts
7d083cf89b81c41556fc3fd5f07019886e0f6783c632475e7181ac4b81887367  scripts/frontends/trace.ts
7c54be394b7a10f60591858a0f08fb1e8dc0941df1f38ede07fbe7719ff56da0  scripts/frontends/value.ts
0d0a9d6b6d6da5a7c48851b86d9d041f22982404dda6288795a1715138d7008b  scripts/frontends/verdict.ts
2c0af8939321c5aaed4b6ecac8ce6a98d0e6774d8bd15d4b02fe4f406b8c9620  scripts/frontends/view.ts
5602beca4e4ac08421cfa07e4da989f0e75439f1d136cc923226909e771dc7ff  scripts/ir.ts
defac41e4cbfca3044c5078c544a0667f857a610c500c5ec96cb3bfaeec7120b  scripts/janitor.ts
058df69d1184029e55d7e81b4fd37a6dc8557c9208979fb7032482d5ab0db448  scripts/kill.ts
61facbc8670af16694ce8ebdf46d1952f2cc17ccb21fcbdda7bb913f638a973e  scripts/lean/Extract.lean
c90c125007747336a47c49c5c07fdbb414fd77773d7f58f1d526fd92a05472e4  scripts/lean/backends/lemma-chart.ts
d199fc34b2d7fe880ccccdfb19c2a27808d9cbbaf9300b5ae84034f369d70e7d  scripts/lean/backends/mermaid.ts
e6655614a47d6319579588899daa59ebb45806721e0d04504b26e12d276de9f3  scripts/lean/backends/proof-chart.ts
794fc1df2b7321d6d8f3c3e3879f84b50c29fffbdc7018c91a611d7508fa05c2  scripts/lean/backends/report.ts
cbeff21342242e5ed0f714e5c3c930ca3dcf40513bdf89bd1b0fa9f5eb505759  scripts/lean/frontends/facts.ts
deaaf238594b757b95ecf1632411b4b61bf6a34e78421535e839a9fe718e8260  scripts/lean/frontends/view.ts
98cd1b1ee803e6ff91610e630dd371330571664ae2053c64cf932b6dd84a0503  scripts/lean/ir.ts
dbe3315db2d3dcb32998dbed0cfeec6bc5360b55dbc3e4fee4c5f12e079176ab  scripts/lean/passes/attribute.ts
109a3e45ee6f27f986e55ac327a47939615c67b55f8ee4ff9ab7850b58ebfe99  scripts/lean/passes/blocks.ts
49869391e08720abb1e75e5dc8ebf1fe83ed83f80d8810d8b6628d10f27cfae9  scripts/lean/passes/budget.ts
89cae883e2e5592abfff145ad1286c12953d7a5476eb68da747c7fc4d7fc0ace  scripts/lean/passes/check.ts
f5ff285e501409e3e7f9b2e36d6ff275e2e2bc2b9f856a9367adf684e0c27911  scripts/lean/passes/contract.ts
02ad1e9839a7b8cd531311ff4354a63b47537682d9ab142aa010bcc4579ca907  scripts/lean/passes/fold.ts
bbf380d3d6808c8cb728c4f42cfbd8418514903f656916d8ad7a2f01d53d6ba0  scripts/lean/passes/inline.ts
4516f74b77b0881d1c835daa1d963d8524d270e38c00da0741479d9b0e991a45  scripts/lean/passes/mark.ts
ad0c7405e9362ddc32d609fcefbc290270046bcf693f022ab9e419221de16151  scripts/lean/passes/reduce.ts
ca1796c6b94d6ab25025d0b27ea4944973ec24ad4a594fb80a20e507097d848c  scripts/lean/passes/trust.ts
c119f8fcc76dfcf8e0fae348abd44772dd37fdbab710d86725b6eec9a49310f8  scripts/lean/passes/view-lemmas.ts
d52436adf46a06c01d14e587a5ef1b2067647927415f82726fb4e6ad44791a2e  scripts/lean/pipeline.ts
ae42db5267daf109f64c73908bcec379908582862091a34273324303cf148257  scripts/lean/run.ts
765eb8738cd597b8b07618d121677e96729ccfdb7b9b8e182f0caacfc9add65d  scripts/lean/toolchain.ts
2c36842f391275b0f343a38947560adee155fab4a744eacef1e595e9f07c4e3d  scripts/package.json
dc8eeee09c3a9a0c060f32fb1d554e01bd80e5265751cdeb041ef3e19561b92a  scripts/passes/annotate.ts
b5ef402369c5e7846be1fd39165e95cbfe715fc36eb9331a0401b26523c539c9  scripts/passes/label.ts
8977dddc6c93bb2e3914d5b50760eb66876107ba51e2b8cf9e18611b4c40c89c  scripts/passes/lift.ts
07d459385849aa35834040bf34e279c39baba68244ec9da17c57703a6ee8e2d4  scripts/passes/loop-check.ts
9af1066b007ef86cb05c5e278eef09f090f1e46eb91d356e5146edbd4fee4ec7  scripts/passes/paths.ts
b52b38f926814937b733221b40bd31075a69a2fb91ecbce2164752a8684bc5d6  scripts/passes/reach.ts
8a6e0618740a14bb7048f6563b4324958177f4685d4d6d90364cc6245b1498b4  scripts/passes/region-check.ts
d740ebfdbb5ec7b4984412a635a596b43af7a77b8bcb49a1463c8afa75299f72  scripts/passes/regions.ts
8aa8d9295ab6762f7f2ffae91a0aee98b1a1314747c875edba4598fdab8ed543  scripts/pipeline.ts
fb6ec4a1835a15e6e72df28bb932b8df5a4c04c5de6f9c270fd63ff5cd148dc7  scripts/run.ts
aeffb7077850fd4c225e3d18049ca6ed7b988cf48e88cd8463526a7feaa74d13  scripts/statechart
52c00116bfb1a956882f00923c14c88c560a0fb6989953da746447cae25649a6  scripts/statechart.ts
6bb2af53f7b251328e6117cd4fb761468dc4d4b96085d31a19304ccb73c32cc1  scripts/tsconfig.json
9a2ef071a41d68a93d67b4723558307d09bfbf9ff7c17591d5d797710a589f58  scripts/worker.ts
```
