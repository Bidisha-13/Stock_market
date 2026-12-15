# Marketview Stock Dashboard

A stock dashboard built with HTML, CSS, browser JavaScript, Node.js, Express, PostgreSQL, Finnhub, and TradingView Lightweight Charts.

## What it includes

- Live Finnhub quote cards with daily change, or clearly labelled synthetic sample quotes and candles when `FINNHUB_API_KEY` is missing. Demo mode is marked `DEMO` / `not live` in the dashboard and never presents samples as live market data.
- Interactive candlesticks with mouse-wheel zoom, drag-to-pan, and 1-day through 5-year history ranges. Sample candles are generated locally for demo mode.
- A per-stock bullish/bearish sentiment switch. The sentiment choice is kept in this browser; the border changes green for bullish and red for bearish.
- A PostgreSQL-backed watchlist, portfolio holdings, and above/below price alerts. Live alerts use Finnhub quotes; demo-mode alerts compare against sample prices only.
- The Finnhub key is used only by the server and is never sent to the browser.

## Setup

1. Install Node.js 18 or newer and start a PostgreSQL server/database.
2. Keep the existing `.env` file private and set its values:

   ```dotenv
   PORT=3000
   FINNHUB_API_KEY=your_finnhub_api_key
   DATABASE_URL=postgresql://username:password@localhost:5432/stock_market
   ```

   For a hosted PostgreSQL service that requires SSL, add `DATABASE_SSL=true`. The application loads `schema.sql` on startup, creating the required tables and indexes if they do not already exist.
   `FINNHUB_API_KEY` is optional: leave it unset or empty to use synthetic demo market data. Set a valid key and restart the server to switch to Finnhub live data.
3. Install dependencies and start the application:

   ```sh
   npm install
   npm start
   ```

4. Open the URL printed by the server (port 3000 by default). Use `npm run dev` while developing, and `npm run check` for JavaScript syntax checks.

The application can start without PostgreSQL; its dashboard and market data still work, but watchlist, portfolio, and alert persistence require a reachable database. Demo prices are illustrative only, are not sourced from a market, and must not be used for investment decisions. The chart library is loaded from the unpkg CDN, so chart rendering requires internet access.

## Project map

- `server.js` serves the UI, validates API requests, calls Finnhub, and handles PostgreSQL-backed operations.
- `schema.sql` defines the watchlist, portfolio, stock, and alert tables.
- `public/index.html` contains the accessible dashboard structure.
- `public/styles.css` defines the responsive dark market-dashboard theme.
- `public/app.js` handles live refresh, forms, data rendering, sentiment preferences, and the interactive chart.
