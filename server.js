require("dotenv").config();

const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const app = express();
const port = Number(process.env.PORT) || 3000;
const FINNHUB_BASE_URL = "https://finnhub.io/api/v1";
const DEFAULT_SYMBOLS = ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "TSLA"];
const COMPANY_NAMES = {
  AAPL: "Apple Inc.",
  AMZN: "Amazon.com, Inc.",
  GOOGL: "Alphabet Inc.",
  META: "Meta Platforms, Inc.",
  MSFT: "Microsoft Corporation",
  NVDA: "NVIDIA Corporation",
  TSLA: "Tesla, Inc."
};
const DEMO_QUOTES = {
  AAPL: { price: 232.56, changePercent: 0.61 },
  MSFT: { price: 518.27, changePercent: -0.41 },
  NVDA: { price: 177.85, changePercent: 1.86 },
  AMZN: { price: 225.94, changePercent: -0.34 },
  GOOGL: { price: 251.12, changePercent: 0.43 },
  TSLA: { price: 425.31, changePercent: -1.96 }
};
const quoteCache = new Map();
const QUOTE_CACHE_MS = 15_000;

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === "true"
        ? true
        : undefined
    })
  : null;

app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

function databaseAvailable(res) {
  if (!pool) {
    sendError(res, 503, "PostgreSQL is not configured. Set DATABASE_URL in .env.");
    return false;
  }
  return true;
}

function normalizeSymbol(value) {
  if (typeof value !== "string") return null;
  const symbol = value.trim().toUpperCase();
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol) ? symbol : null;
}

function positiveNumber(value) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function hasFinnhubApiKey() {
  return typeof process.env.FINNHUB_API_KEY === "string" &&
    process.env.FINNHUB_API_KEY.trim().length > 0;
}

function demoQuote(symbol) {
  const sample = DEMO_QUOTES[symbol];
  const seed = [...symbol].reduce((value, character) => value * 31 + character.charCodeAt(0), 7);
  const changePercent = sample ? sample.changePercent : ((seed % 401) - 200) / 100;
  const price = sample ? sample.price : 35 + (seed % 420) + ((seed % 97) / 100);
  const previousClose = price / (1 + changePercent / 100);
  return {
    symbol,
    companyName: COMPANY_NAMES[symbol] || symbol,
    price,
    change: price - previousClose,
    changePercent,
    high: price * 1.012,
    low: price * 0.988,
    open: previousClose,
    previousClose,
    timestamp: null
  };
}

function demoCandles(symbol, from, to, resolution) {
  const quote = demoQuote(symbol);
  const seed = [...symbol].reduce((value, character) => value * 31 + character.charCodeAt(0), 7);
  const intraday = ["1", "5", "15", "30", "60"].includes(resolution);
  const barSeconds = intraday ? Number(resolution) * 60 : 24 * 60 * 60;
  const daySeconds = 24 * 60 * 60;
  const maxBars = 2_000;
  const interval = Math.max(barSeconds, Math.ceil((to - from) / (maxBars * barSeconds)) * barSeconds);
  const firstTime = Math.ceil(from / interval) * interval;
  const lastDay = Math.floor(to / daySeconds);
  const candles = [];

  function closeAt(time) {
    if (intraday) {
      const progress = (time - from) / Math.max(to - from, 1);
      const wave = 0.005 * Math.sin(progress * Math.PI * 8 + seed) +
        0.002 * Math.sin(progress * Math.PI * 17 + seed / 3);
      const endingWave = 0.005 * Math.sin(Math.PI * 8 + seed) +
        0.002 * Math.sin(Math.PI * 17 + seed / 3);
      return quote.price * (1 + wave - endingWave + 0.002 * (progress - 1));
    }

    const daysAgo = Math.max(0, lastDay - Math.floor(time / daySeconds));
    const wave = 0.035 * Math.sin((daysAgo + seed) / 11) +
      0.065 * Math.sin((daysAgo + seed) / 41);
    const endingWave = 0.035 * Math.sin(seed / 11) + 0.065 * Math.sin(seed / 41);
    return quote.price * Math.exp(0.00012 * daysAgo + wave - endingWave);
  }

  for (let time = firstTime; time <= to; time += interval) {
    if (!intraday) {
      const weekday = new Date(time * 1000).getUTCDay();
      if (weekday === 0 || weekday === 6) continue;
    }
    const close = closeAt(time);
    const open = closeAt(time - interval);
    const wick = 0.002 + (Math.abs(Math.sin(time / interval + seed)) % 1) * 0.006;
    candles.push({
      time,
      open,
      high: Math.max(open, close) * (1 + wick),
      low: Math.min(open, close) * (1 - wick),
      close
    });
  }
  return candles;
}

async function ensureStock(symbol) {
  const companyName = COMPANY_NAMES[symbol] || symbol;
  await pool.query(
    `INSERT INTO stocks (symbol, company_name) VALUES ($1, $2)
     ON CONFLICT (symbol) DO UPDATE SET company_name = COALESCE(stocks.company_name, EXCLUDED.company_name)`,
    [symbol, companyName]
  );
}

async function fetchFinnhub(endpoint, params) {
  if (!hasFinnhubApiKey()) {
    const error = new Error("Finnhub is not configured. Set FINNHUB_API_KEY in .env.");
    error.status = 503;
    throw error;
  }

  const url = new URL(`${FINNHUB_BASE_URL}${endpoint}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  url.searchParams.set("token", process.env.FINNHUB_API_KEY.trim());

  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    const error = new Error(`Finnhub returned HTTP ${response.status}.`);
    error.status = 502;
    throw error;
  }
  return response.json();
}

async function getQuote(symbol) {
  const cached = quoteCache.get(symbol);
  if (cached && Date.now() - cached.cachedAt < QUOTE_CACHE_MS) return cached.value;
  if (!hasFinnhubApiKey()) return demoQuote(symbol);

  const data = await fetchFinnhub("/quote", { symbol });
  if (!Number.isFinite(data.c) || !Number.isFinite(data.pc)) {
    const error = new Error(`Finnhub did not return a quote for ${symbol}.`);
    error.status = 404;
    throw error;
  }

  const value = {
    symbol,
    companyName: COMPANY_NAMES[symbol] || symbol,
    price: data.c,
    change: Number.isFinite(data.d) ? data.d : data.c - data.pc,
    changePercent: Number.isFinite(data.dp) ? data.dp : ((data.c - data.pc) / data.pc) * 100,
    high: data.h,
    low: data.l,
    open: data.o,
    previousClose: data.pc,
    timestamp: data.t
  };
  quoteCache.set(symbol, { value, cachedAt: Date.now() });
  return value;
}

app.get("/api/health", async (_req, res) => {
  let database = "not_configured";
  if (pool) {
    try {
      await pool.query("SELECT 1");
      database = "connected";
    } catch (error) {
      console.error("PostgreSQL health check failed:", error.message);
      database = "unavailable";
    }
  }
  res.json({
    status: "ok",
    database,
    finnhub: hasFinnhubApiKey() ? "configured" : "not_configured",
    marketData: hasFinnhubApiKey() ? "live" : "demo"
  });
});

app.get("/api/market/quotes", async (req, res) => {
  const requestedSymbols = req.query.symbols
    ? String(req.query.symbols).split(",").map(normalizeSymbol)
    : DEFAULT_SYMBOLS;
  if (!requestedSymbols.length || requestedSymbols.some((symbol) => !symbol)) {
    return sendError(res, 400, "Provide valid comma-separated stock symbols.");
  }
  const symbols = [...new Set(requestedSymbols)];
  if (symbols.length > 12) return sendError(res, 400, "Request no more than 12 symbols at a time.");

  const results = await Promise.allSettled(symbols.map(getQuote));
  const quotes = [];
  const errors = [];
  let integrationStatus = 0;
  results.forEach((result, index) => {
    if (result.status === "fulfilled") quotes.push(result.value);
    else {
      const error = result.reason;
      errors.push({ symbol: symbols[index], error: error.message });
      if (error.status === 503) integrationStatus = 503;
      else if (error.status === 502 && integrationStatus !== 503) integrationStatus = 502;
      console.error(`Quote request failed for ${symbols[index]}:`, error.message);
    }
  });

  if (pool && quotes.length) {
    try {
      const symbolsWithQuotes = quotes.map((quote) => quote.symbol);
      const prices = quotes.map((quote) => quote.price);
      await pool.query(
        `UPDATE price_alerts AS alert
         SET is_triggered = TRUE
         FROM unnest($1::varchar[], $2::numeric[]) AS quote(symbol, price)
         WHERE alert.symbol = quote.symbol
           AND alert.is_triggered = FALSE
           AND ((alert.condition = 'above' AND quote.price >= alert.target_price)
             OR (alert.condition = 'below' AND quote.price <= alert.target_price))`,
        [symbolsWithQuotes, prices]
      );
    } catch (error) {
      console.error("Could not update price alerts:", error.message);
    }
  }

  const status = quotes.length === 0 && errors.length ? integrationStatus || 502 : 200;
  return res.status(status).json({
    quotes,
    errors,
    mode: hasFinnhubApiKey() ? "live" : "demo",
    ...(status !== 200 ? { error: errors[0].error } : {})
  });
});

app.get("/api/market/candles", async (req, res) => {
  const symbol = normalizeSymbol(req.query.symbol);
  const resolution = String(req.query.resolution || "D");
  const allowedResolutions = new Set(["1", "5", "15", "30", "60", "D", "W", "M"]);
  const from = Number(req.query.from);
  const to = Number(req.query.to);
  if (!symbol || !allowedResolutions.has(resolution) ||
      !Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= from) {
    return sendError(res, 400, "Provide a valid symbol, resolution, and time range.");
  }
  if (to - from > 5 * 366 * 24 * 60 * 60) {
    return sendError(res, 400, "Historical ranges are limited to five years.");
  }

  try {
    if (!hasFinnhubApiKey()) {
      return res.json({
        symbol,
        candles: demoCandles(symbol, from, to, resolution),
        mode: "demo"
      });
    }
    const data = await fetchFinnhub("/stock/candle", { symbol, resolution, from, to });
    if (data.s !== "ok") return sendError(res, 404, `No historical candles found for ${symbol}.`);
    const candles = data.t.map((time, index) => ({
      time,
      open: data.o[index],
      high: data.h[index],
      low: data.l[index],
      close: data.c[index]
    }));
    return res.json({ symbol, candles, mode: "live" });
  } catch (error) {
    console.error(`Historical data request failed for ${symbol}:`, error.message);
    return sendError(res, error.status || 502, error.message);
  }
});

app.get("/api/watchlist", async (_req, res) => {
  if (!databaseAvailable(res)) return;
  try {
    const { rows } = await pool.query(
      `SELECT watchlist.id, watchlist.symbol, stocks.company_name AS "companyName"
       FROM watchlist JOIN stocks ON stocks.symbol = watchlist.symbol
       ORDER BY watchlist.created_at DESC`
    );
    return res.json(rows);
  } catch (error) {
    console.error("Could not load watchlist:", error.message);
    return sendError(res, 503, "Could not load the watchlist. Check the PostgreSQL connection.");
  }
});

app.post("/api/watchlist", async (req, res) => {
  if (!databaseAvailable(res)) return;
  const symbol = normalizeSymbol(req.body && req.body.symbol);
  if (!symbol) return sendError(res, 400, "Enter a valid stock symbol.");
  try {
    await ensureStock(symbol);
    const { rows } = await pool.query(
      `INSERT INTO watchlist (symbol) VALUES ($1)
       ON CONFLICT (symbol) DO UPDATE SET symbol = EXCLUDED.symbol
       RETURNING id, symbol`,
      [symbol]
    );
    return res.status(201).json({ ...rows[0], companyName: COMPANY_NAMES[symbol] || symbol });
  } catch (error) {
    console.error("Could not add watchlist symbol:", error.message);
    return sendError(res, 503, "Could not update the watchlist.");
  }
});

app.delete("/api/watchlist/:id", async (req, res) => {
  if (!databaseAvailable(res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return sendError(res, 400, "Invalid watchlist entry.");
  try {
    const result = await pool.query("DELETE FROM watchlist WHERE id = $1", [id]);
    if (!result.rowCount) return sendError(res, 404, "Watchlist entry not found.");
    return res.status(204).end();
  } catch (error) {
    console.error("Could not remove watchlist symbol:", error.message);
    return sendError(res, 503, "Could not update the watchlist.");
  }
});

app.get("/api/portfolio", async (_req, res) => {
  if (!databaseAvailable(res)) return;
  try {
    const { rows } = await pool.query(
      `SELECT portfolio.id, portfolio.symbol, stocks.company_name AS "companyName",
              portfolio.quantity, portfolio.entry_price AS "entryPrice", portfolio.created_at AS "createdAt"
       FROM portfolio JOIN stocks ON stocks.symbol = portfolio.symbol
       ORDER BY portfolio.created_at DESC`
    );
    return res.json(rows);
  } catch (error) {
    console.error("Could not load portfolio:", error.message);
    return sendError(res, 503, "Could not load the portfolio. Check the PostgreSQL connection.");
  }
});

app.post("/api/portfolio", async (req, res) => {
  if (!databaseAvailable(res)) return;
  const symbol = normalizeSymbol(req.body && req.body.symbol);
  const quantity = positiveNumber(req.body && req.body.quantity);
  const entryPrice = positiveNumber(req.body && req.body.entryPrice);
  if (!symbol || !quantity || !entryPrice) {
    return sendError(res, 400, "Enter a valid symbol, quantity, and purchase price.");
  }
  try {
    await ensureStock(symbol);
    const { rows } = await pool.query(
      `INSERT INTO portfolio (symbol, quantity, entry_price)
       VALUES ($1, $2, $3)
       RETURNING id, symbol, quantity, entry_price AS "entryPrice", created_at AS "createdAt"`,
      [symbol, quantity, entryPrice]
    );
    return res.status(201).json({
      ...rows[0],
      companyName: COMPANY_NAMES[symbol] || symbol
    });
  } catch (error) {
    console.error("Could not add portfolio holding:", error.message);
    return sendError(res, 503, "Could not save this holding.");
  }
});

app.delete("/api/portfolio/:id", async (req, res) => {
  if (!databaseAvailable(res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return sendError(res, 400, "Invalid portfolio holding.");
  try {
    const result = await pool.query("DELETE FROM portfolio WHERE id = $1", [id]);
    if (!result.rowCount) return sendError(res, 404, "Portfolio holding not found.");
    return res.status(204).end();
  } catch (error) {
    console.error("Could not remove portfolio holding:", error.message);
    return sendError(res, 503, "Could not update the portfolio.");
  }
});

app.get("/api/alerts", async (_req, res) => {
  if (!databaseAvailable(res)) return;
  try {
    const { rows } = await pool.query(
      `SELECT id, symbol, target_price AS "targetPrice", condition,
              is_triggered AS "isTriggered", created_at AS "createdAt"
       FROM price_alerts ORDER BY created_at DESC`
    );
    return res.json(rows);
  } catch (error) {
    console.error("Could not load price alerts:", error.message);
    return sendError(res, 503, "Could not load price alerts. Check the PostgreSQL connection.");
  }
});

app.post("/api/alerts", async (req, res) => {
  if (!databaseAvailable(res)) return;
  const symbol = normalizeSymbol(req.body && req.body.symbol);
  const targetPrice = positiveNumber(req.body && req.body.targetPrice);
  const condition = req.body && req.body.condition;
  if (!symbol || !targetPrice || !["above", "below"].includes(condition)) {
    return sendError(res, 400, "Enter a valid symbol, target price, and alert direction.");
  }
  try {
    await ensureStock(symbol);
    const { rows } = await pool.query(
      `INSERT INTO price_alerts (symbol, target_price, condition)
       VALUES ($1, $2, $3)
       RETURNING id, symbol, target_price AS "targetPrice", condition,
                 is_triggered AS "isTriggered", created_at AS "createdAt"`,
      [symbol, targetPrice, condition]
    );
    return res.status(201).json(rows[0]);
  } catch (error) {
    console.error("Could not create price alert:", error.message);
    return sendError(res, 503, "Could not save this price alert.");
  }
});

app.delete("/api/alerts/:id", async (req, res) => {
  if (!databaseAvailable(res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return sendError(res, 400, "Invalid price alert.");
  try {
    const result = await pool.query("DELETE FROM price_alerts WHERE id = $1", [id]);
    if (!result.rowCount) return sendError(res, 404, "Price alert not found.");
    return res.status(204).end();
  } catch (error) {
    console.error("Could not remove price alert:", error.message);
    return sendError(res, 503, "Could not delete this price alert.");
  }
});

async function start() {
  if (pool) {
    try {
      const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
      await pool.query(schema);
      console.log("PostgreSQL schema is ready.");
    } catch (error) {
      console.error("PostgreSQL initialization failed:", error.message);
    }
  } else {
    console.warn("DATABASE_URL is not set. PostgreSQL features will be unavailable.");
  }

  app.listen(port, () => {
    console.log(`Stock dashboard running at http://localhost:${port}`);
  });
}

start();