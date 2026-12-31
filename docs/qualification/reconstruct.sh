#!/usr/bin/env bash
# Historical replay only. Create a new detached worktree, never patch a checkout.
set -euo pipefail
pins=(
  623ac15e511c31c8b7525b1d839bd0ff63481b32
  d2bce6975487fa8398eef13dd1ab7270bd673a62
  b31b43cda38984e3df272eb9e717d7dfe8fb45bb
  eeb4ecd8885e03125ea9bfcab2a8a29648f6eaf1
  65127bbd7b17880ba0fc36ded8530228c505f57a
  f9416f9e8d513f9319a598b139f68339a7cd45e2
  1b41b58c3de7b454b2476ce154eb982116aa451e
  7e03d9b2f93873aae7619c5e4b8426eef17f946c
  27562c6d4ddf506df0fa94ff6e8f5f47da432d5c
  56f5be96c6015ed28b6efa4585a149fc318616d6
  8fbe6ac2a7379107e5e52920c35341140b07c1fe
  1e5c57cbbb1b744d68971f17e151e2ea51610123
  7b9ba08c586a8cb21d25f204e2fe7749e5689806
  892b2ebbadd991582314f71d082bb0c85f035a30
  a4531163c050e122d62c2f62ff3e1129fe135c7d
  b9af6c0ff6107be2d49a0559a4052ea08a42639e
  6426279f2d57f90ff6093c226e06a52d091952e7
)
git fetch origin "${pins[@]}"
out=$(mktemp -d)/candidate
git worktree add --detach "$out" "${pins[0]}"
cd "$out"
echo "Reconstructing in $out"
git merge --no-edit -s ort -X theirs "${pins[1]}"
for pin in "${pins[@]:2:13}"; do
  git merge --no-edit -s ort -X ours "$pin"
done
# Restore independent additions at the same insertion points.
for pair in 'eeb4ecd8:Visible input coordinates' '65127bbd:Flat browser replay'; do
  printf '\n' >> native/engine/README.md
  git show "${pair%:*}:native/engine/README.md" | sed -n "/^### ${pair#*:}/,\$p" >> native/engine/README.md
done
git show 7e03d9b2:tests/consumers/startup.spec.ts | sed -n "/^test('packed shaping/,\$p" >> tests/consumers/startup.spec.ts
sed -i "/^  disableCulling?: boolean;/a\\  transitions?: import('./motion/hosted-transitions.ts').HostedTransitions | undefined;" src/runtime/paint.ts
sed -i "1a\\import type { HostedTransitions } from './motion/hosted-transitions.ts';\\nimport { HostedValues } from './motion/hosted-values.ts';" src/runtime/runtime.ts
# Regenerate the optional package asset after integrating the Yoga parser fix.
# Run the pinned build without its final comparison against the older asset.
sed '/^cmp build\/engine-wasm\/engine.wasm assets\/engine.wasm$/d' native/engine/check.sh >native/engine/rebuild-local.sh
npm ci
bash native/engine/rebuild-local.sh
rm native/engine/rebuild-local.sh
cp build/engine-wasm/engine.wasm assets/
git add -u
test "$(git write-tree)" = caa051c6e1aaff8d7cbfb0a09c59e2ef7e1ff055
git commit -m 'Reconstruct initial qualification tree'
git merge --no-edit "${pins[15]}" "${pins[16]}"
test "$(git write-tree)" = 0c1487235469b515e561b3b2c76eb82d27300176
echo "Verified qualification tree at $out"
