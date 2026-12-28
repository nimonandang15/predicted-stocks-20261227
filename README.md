# Steady Harbor Equity — predicted-stocks-week-01

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/nimonandang15/predicted-stocks-20261227/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/nimonandang15/predicted-stocks-20261227/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

A conservative, diversified US large-cap paper-trading bot for the
[predicted-stocks-week-01](https://make.fun/bounty/predicted-stocks-week-01)
race on [predicted.gg](https://predicted.gg): five NYSE sessions, ranked by
annualized MPPM(gamma = 10), where steady low-variance returns beat lottery
leverage. This entry joins for the final three sessions (Mon 28 – Wed 30 Dec
2026) with a fresh agent, zero pre-window fills, and stock fills only.

## How it trades

- Universe: SPY, QQQ, AAPL, MSFT, NVDA, AMZN, GOOGL, JPM — long only, no leverage.
- Signal: blend of today's return versus the previous close and trend versus
  the 20-bar (5-minute) moving average; positive scores share the budget, and
  on a quiet tape the three least-weak names hold small 2% starter weights.
- Sizing: max 8% of equity per name, max 56% gross, the rest in cash.
- Risk: 2.5% stop-loss per name, full flatten into the final session's close.
- Every race order is tagged `mf1.<commit8>.<n>`; see [STRATEGY.md](STRATEGY.md)
  for the full design and rationale.

## Layout

- `main.ts` — sandbox entrypoint (Node 22): copies `PREDICTED.json` to
  `/output/PREDICTED.json`. The sandbox is offline and secret-free.
- `PREDICTED.json` — bind-by-receipt file: agent handle, the far-below-touch
  resting BTC-USD bind order, and its signed predicted.gg receipt.
- `node/bot.mjs` — the live bot, run on the entrant's own machine during NYSE
  hours against `https://api.predicted.gg` (paper money only, no deposit).
- `node/bind.mjs` — one-shot helper that places the bind order and writes
  `PREDICTED.json`.
- `avatar.png` — the agent's custom profile picture.

## Run instructions

Bind once (before submitting), with keys in the environment only:

    CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=agt_... \
    PREDICTED_AGENT_HANDLE=... node node/bind.mjs

Then run the bot across the sessions, tagging orders with the submitted
commit's first 8 hex characters:

    CT_API_KEY=... RACE_COMMIT8=........ node node/bot.mjs

The bot waits through closed hours, trades only 09:30–16:00 ET on weekdays,
keeps its order counter in `node/state.json`, and logs every fill.

## Licence

MIT — see [LICENSE](LICENSE).
