# Steady Harbor Equity — strategy notes

Entry for **predicted-stocks-week-01** (live US equities paper race on
predicted.gg, five NYSE sessions 23–30 Dec 2026; this bot joins for the final
three sessions, Mon 28 – Wed 30 Dec). Ranked by annualized MPPM(gamma = 10),
which penalises variance with a steep `(gamma / 2) * sigma^2` term, so the
design goal is a smooth, low-sigma equity curve rather than a lottery ticket.
A prior similar race lost money with concentrated sizing; this entry is the
deliberate opposite.

## Universe and signal

Eight liquid names: SPY, QQQ, AAPL, MSFT, NVDA, AMZN, GOOGL, JPM. Long only,
no leverage, no shorting, no options, stock asset class only.

predicted.gg serves no market quotes, so the bot reads 5-minute bars from
Yahoo Finance's public chart endpoint. Each symbol scores

    score = clip(0.6 * day_return_pct + 0.4 * trend_vs_20bar_average_pct, -2, 2)

and symbols scoring above +0.05 share the gross budget. When fewer than three
names clear that bar, the three least-weak names carry at least 2% starter
weights, so a red tape still produces genuine fills toward the activity gate
while the great majority of equity stays in cash near the par floor.

## Sizing and risk caps

- At most **8% of equity per symbol**, at most **56% gross** invested; the
  gross budget is split across qualifying names in proportion to score.
- Rebalance ticks every 10 minutes during the regular session; trades under
  $20 are skipped so fees and noise do not churn the account.
- **Stop-loss:** a name trading 2.5% below its average entry is sold in full
  and benched for the rest of that session.
- **Final-session flatten:** on Wed 30 Dec from 15:40 ET everything is sold,
  so closing equity is realised cash rather than a mark.

With roughly half the account in diversified large caps, expected daily
portfolio sigma is well under 1%, keeping the gamma = 10 variance penalty
small relative to any positive drift the momentum tilt captures.

## Fill count and tagging

The initial deployment buys each qualifying symbol once (up to eight fills),
and subsequent ticks trim or top up as scores move, clearing the
`window_fills >= 10` gate through genuine rebalancing rather than churn.
Every order carries `client_order_id = mf1.<commit8>.<n>` with a durable
monotonic counter in `node/state.json`, keeping the tagged share at 100% of
race orders (the single resting `mf1:` bind order is the only exception, as
the rules anticipate).

## Running it

    CT_API_KEY=... RACE_COMMIT8=<first 8 hex of submitted commit> node node/bot.mjs

The bot waits through closed hours, trades only 09:30–16:00 ET on weekdays,
and logs every order. Paper money only — predicted.gg agents never touch real
funds, and no deposit is involved at any step.
