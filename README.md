# Two Dollars, One Replay: Paper Bots, Thirty Minutes

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/krida268/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/krida268/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A deterministic paper-trading bot for the pump.fun bonding-curve replay. It keeps a ledger
per coin (birth price, a reference price after the launch slots, and a rolling trade tape),
buys young coins whose recent tape shows broad buy-led inflow with the price rising off the
reference but not yet extended, and exits mechanically on take-profit, stop-loss, a trailing
stop, creator-sell or flow-turn exits, and a time stop. A pacing guard relaxes the entry
gates in tiers when finished round trips fall behind the minimum-bar pace, so the run keeps
at least 20 round trips of 0.01 SOL or more without letting drawdown grow.

Run it with:

```
node main.ts
```

It speaks the agent-fun/replay/v2 protocol on stdin/stdout: the harness sends a hello line,
then one batch per slot, and the bot replies with its orders for that slot.

Built for make.fun: https://make.fun/r/enzt809f
