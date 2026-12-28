// Steady Harbor Equity — live paper-trading bot for predicted-stocks-week-01.
//
// Runs on the entrant's own machine against https://api.predicted.gg during the
// remaining NYSE sessions (Mon 28, Tue 29, Wed 30 Dec 2026, 09:30-16:00 ET).
// Paper money only: predicted.gg agents trade a simulated account, no deposit.
//
// Strategy, tuned for MPPM(gamma = 10) where variance is penalised steeply:
//   * Universe: eight liquid US large caps / index ETFs, long only, no leverage.
//   * Signal: each symbol scores on (a) today's return versus the previous close
//     and (b) price versus its 20-bar (5-minute) moving average. Positive
//     scores share the budget; a quiet tape leaves 2% starter weights on the
//     three least-weak names so the fill gate keeps making progress.
//   * Sizing: at most 8% of equity per symbol and at most 56% gross exposure,
//     scaled down further when the cross-sectional signal is weak. Small,
//     diversified positions keep daily sigma low, which gamma = 10 rewards.
//   * Risk caps: a position is cut if it falls 2.5% below its average entry,
//     and everything is flattened in the last 20 minutes of the final session
//     (Wed 30 Dec) so the closing equity is realised, not marked.
//   * Fill count: the initial deployment buys each qualifying symbol once and
//     later ticks trim or top up in small steps, which clears the >= 10 window
//     fills gate without churn. Every order is tagged mf1.<commit8>.<n>.
//
// Environment (never commit keys):
//   CT_API_KEY      API key of the bound predicted.gg agent (required)
//   RACE_COMMIT8    First 8 hex chars of the submitted commit SHA (required)
//   PREDICTED_API_URL  API base URL (default https://api.predicted.gg)
//   POLL_INTERVAL_SEC  Seconds between ticks (default 600)
//   STATE_FILE      Durable state path (default ./state.json beside this file)
//   ONCE=1          Run a single tick and exit (dry checks outside sessions)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ASSET_CLASS = 'stock';
const TIME_IN_FORCE = 'day';
const UNIVERSE = ['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'JPM'];
const MAX_SYMBOL_FRAC = 0.08; // 8% of equity per name, hard cap
const MAX_GROSS_FRAC = 0.56; // 56% total invested, rest stays in cash
const MIN_TRADE_USD = 20; // ignore dust rebalances (fees and noise)
const STOP_LOSS_FRAC = 0.025; // cut a name 2.5% below average entry
const FINAL_SESSION = '2026-12-30'; // flatten into this close

const here = dirname(fileURLToPath(import.meta.url));
const stateFile = process.env.STATE_FILE?.trim() || join(here, 'state.json');

function requiredEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

function loadState() {
  if (existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (Number.isInteger(parsed.seq)) return parsed;
    } catch {
      // fall through to a fresh state; seq reuse is guarded by the venue
    }
  }
  return { seq: 0, entries: {}, stoppedOut: {}, flattened: false };
}

function saveState(state) {
  writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

async function apiJson(baseUrl, apiKey, path, init = {}) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

// predicted.gg serves no market quotes, so prices come from Yahoo Finance's
// public chart endpoint: 5-minute bars for five days plus the previous close.
async function fetchQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=5m&range=5d`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
  if (!res.ok) throw new Error(`price feed HTTP ${res.status} for ${symbol}`);
  const doc = await res.json();
  const result = doc?.chart?.result?.[0];
  const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter(
    (c) => Number.isFinite(c) && c > 0,
  );
  const price = Number(result?.meta?.regularMarketPrice ?? closes.at(-1));
  // meta.previousClose is yesterday's close; chartPreviousClose is the close
  // before the whole 5-day range and must not be used as the day baseline.
  const prevClose = Number(result?.meta?.previousClose ?? NaN);
  if (!Number.isFinite(price) || price <= 0 || closes.length < 20) return null;
  return { price, prevClose, closes };
}

// Positive score means "own it": blend of day return and trend versus the
// 20-bar average, both in percent, clipped so one hot name cannot dominate.
function scoreQuote(quote) {
  const dayReturn = Number.isFinite(quote.prevClose) && quote.prevClose > 0
    ? (quote.price / quote.prevClose - 1) * 100
    : 0;
  const window = quote.closes.slice(-20);
  const average = window.reduce((a, b) => a + b, 0) / window.length;
  const trend = (quote.price / average - 1) * 100;
  const raw = 0.6 * dayReturn + 0.4 * trend;
  return Math.max(-2, Math.min(2, raw));
}

// NYSE regular session in America/New_York, weekdays only. The race sessions
// are Mon 28, Tue 29 and Wed 30 Dec 2026; Christmas and the weekend are shut.
function sessionInfo(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  const weekday = get('weekday');
  const open = !['Sat', 'Sun'].includes(weekday) && minutes >= 570 && minutes < 960;
  return { date, minutes, open, finalDay: date === FINAL_SESSION };
}

async function placeOrder(ctx, request) {
  ctx.state.seq += 1;
  const clientOrderId = `mf1.${ctx.commit8}.${ctx.state.seq}`;
  saveState(ctx.state); // persist the counter before sending, never reuse an id
  const accepted = await apiJson(ctx.baseUrl, ctx.apiKey, '/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, ...request }),
  });
  const status = accepted.order?.status ?? 'accepted';
  const filled = accepted.order?.filled_qty ?? '?';
  console.log(
    `[${new Date().toISOString()}] ${request.side} ${request.symbol} ` +
      `${request.notional ? `$${request.notional}` : `${request.qty} sh`} ` +
      `id=${clientOrderId} status=${status} filled_qty=${filled}`,
  );
  return accepted;
}

async function tick(ctx) {
  const session = sessionInfo();
  if (!session.open) {
    console.log(`[${new Date().toISOString()}] NYSE closed (${session.date}); waiting`);
    return;
  }
  const [account, posList] = await Promise.all([
    apiJson(ctx.baseUrl, ctx.apiKey, '/v1/account'),
    apiJson(ctx.baseUrl, ctx.apiKey, '/v1/positions'),
  ]);
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  const positions = new Map(
    (posList.items ?? posList.positions ?? []).map((p) => [
      String(p.symbol),
      { qty: Number(p.qty ?? 0), avgPrice: Number(p.avg_price ?? p.average_price ?? 0) },
    ]),
  );

  // Final session, last 20 minutes: realise everything and stop.
  if (session.finalDay && session.minutes >= 940 && !ctx.state.flattened) {
    for (const [symbol, pos] of positions) {
      if (pos.qty > 0) {
        await placeOrder(ctx, {
          symbol,
          asset_class: ASSET_CLASS,
          side: 'sell',
          type: 'market',
          qty: pos.qty.toFixed(6),
          time_in_force: TIME_IN_FORCE,
        });
      }
    }
    ctx.state.flattened = true;
    saveState(ctx.state);
    console.log(`[${new Date().toISOString()}] flattened for the final close`);
    return;
  }
  if (ctx.state.flattened) return;

  const quotes = new Map();
  for (const symbol of UNIVERSE) {
    try {
      const quote = await fetchQuote(symbol);
      if (quote) quotes.set(symbol, { ...quote, score: scoreQuote(quote) });
    } catch (err) {
      console.warn(`[${new Date().toISOString()}] no quote for ${symbol}: ${err.message}`);
    }
  }
  if (quotes.size === 0) return;

  // Harbor-light sizing: names clearing the momentum bar split the gross
  // budget by score strength, never breaching the per-name ceiling.
  const positive = [...quotes.entries()].filter(([, q]) => q.score > 0.05);
  const scoreSum = positive.reduce((sum, [, q]) => sum + q.score, 0);
  const targets = new Map();
  for (const [symbol, quote] of positive) {
    const share = scoreSum > 0 ? quote.score / scoreSum : 0;
    targets.set(symbol, Math.min(MAX_SYMBOL_FRAC, MAX_GROSS_FRAC * share));
  }
  // Quiet-tape starter sleeve: when fewer than three names clear the bar,
  // the three least-weak names still carry a modest two-percent toehold.
  // That keeps genuine fills flowing toward the activity gate on red days
  // while the sleeve's six-percent footprint stays far inside both caps,
  // and the stop-loss bench below can still veto any starter name.
  if (positive.length < 3) {
    const rankedByScore = [...quotes.entries()].sort((a, b) => b[1].score - a[1].score);
    for (const [symbol] of rankedByScore.slice(0, 3)) {
      const starterWeight = Math.min(MAX_SYMBOL_FRAC, 0.02);
      targets.set(symbol, Math.max(targets.get(symbol) ?? 0, starterWeight));
    }
  }

  for (const symbol of UNIVERSE) {
    const quote = quotes.get(symbol);
    const pos = positions.get(symbol) ?? { qty: 0, avgPrice: 0 };
    if (!quote) continue;
    const currentValue = pos.qty * quote.price;
    let targetValue = equity * (targets.get(symbol) ?? 0);

    // Stop-loss: a name 2.5% under its average entry is cut and benched today.
    const entry = ctx.state.entries[symbol] ?? pos.avgPrice;
    if (pos.qty > 0 && entry > 0 && quote.price < entry * (1 - STOP_LOSS_FRAC)) {
      targetValue = 0;
      ctx.state.stoppedOut[symbol] = session.date;
    }
    if (ctx.state.stoppedOut[symbol] === session.date && pos.qty === 0) targetValue = 0;

    const delta = targetValue - currentValue;
    if (Math.abs(delta) < MIN_TRADE_USD) continue;
    if (delta > 0) {
      await placeOrder(ctx, {
        symbol,
        asset_class: ASSET_CLASS,
        side: 'buy',
        type: 'market',
        notional: delta.toFixed(2),
        time_in_force: TIME_IN_FORCE,
      });
      const heldValue = currentValue + delta;
      const heldQty = pos.qty + delta / quote.price;
      ctx.state.entries[symbol] = heldQty > 0 ? heldValue / heldQty : quote.price;
    } else if (pos.qty > 0) {
      const sellQty = Math.min(pos.qty, Math.abs(delta) / quote.price);
      if (sellQty * quote.price < MIN_TRADE_USD && targetValue > 0) continue;
      await placeOrder(ctx, {
        symbol,
        asset_class: ASSET_CLASS,
        side: 'sell',
        type: 'market',
        qty: sellQty.toFixed(6),
        time_in_force: TIME_IN_FORCE,
      });
      if (targetValue === 0) delete ctx.state.entries[symbol];
    }
    saveState(ctx.state);
  }
  console.log(
    `[${new Date().toISOString()}] tick done equity=$${equity.toFixed(2)} ` +
      `targets=${[...targets.entries()].map(([s, w]) => `${s}:${(w * 100).toFixed(1)}%`).join(' ') || 'cash'}`,
  );
}

async function main() {
  const baseUrl = process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg';
  const apiKey = requiredEnv('CT_API_KEY');
  const commit8 = requiredEnv('RACE_COMMIT8').toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const pollSec = Math.max(60, Number(process.env.POLL_INTERVAL_SEC ?? '600'));
  const ctx = { baseUrl, apiKey, commit8, state: loadState() };
  console.log(
    `Steady Harbor Equity bot starting (commit8=${commit8}, poll=${pollSec}s, ` +
      `universe=${UNIVERSE.join(',')}, seq=${ctx.state.seq})`,
  );
  while (true) {
    try {
      await tick(ctx);
    } catch (err) {
      console.error(`[${new Date().toISOString()}] tick error: ${err.message}`);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
