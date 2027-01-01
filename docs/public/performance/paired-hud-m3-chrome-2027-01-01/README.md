# Drawing on the page against the worker, Apple M3, 1 January 2027

Both attempts are **inconclusive**. Neither shows that one way is faster.

- **Setup:** MacBook Air, Apple M3, 8 GB, macOS 27.2, built-in 60 Hz display, installed Chrome, the HUD
  workloads `hud-v1`, five blocks of one run on the page and one in the worker. The order alternates.
- **Revision:** `eb0f8235bdb37d0f66eb1e2df42650fa23d8cfd2`, source of 0.18.0 with the benchmark's own changes.
- **Why inconclusive:** at the 95th percentile, frames came every 18.0 to 18.7 ms in the second attempt, for both
  ways. The rules, written before the runs, allow 17.7 ms on a 60 Hz display.
- **Attempts:** the second was the one repeat those rules allow. It began at a load of 2.88. macOS background
  services became busy while it ran.

`attempt-1` and `attempt-2` hold the original files and their checksums. To read them:

```sh
node tools/qualification/paired-drawing.ts docs/public/performance/paired-hud-m3-chrome-2027-01-01/attempt-2 60
```

A Radeon 680M, a phone with little memory and a 120 Hz display remain to be measured in
[#278](https://github.com/VictorQueiroz/ludic-canvas/issues/278). This computer does not replace them.
