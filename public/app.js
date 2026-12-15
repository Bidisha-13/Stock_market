"use strict";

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
const state = {
  quotes: new Map(),
  watchlist: [],
  portfolio: [],
  alerts: [],
  selectedSymbol: "AAPL",
  range: "1Y",
  marketMode: "live",
  chart: null,
  candleSeries: null
};
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);
const companyName = (symbol) => COMPANY_NAMES[symbol] || symbol;
const formatPrice = (value) => currency.format(Number(value) || 0);
const formatChange = (value) => `${Number(value) >= 0 ? "+" : ""}${Number(value).toFixed(2)}%`;

function showToast(message, type = "success") {
  const toast = document.createElement("div");
  toast.className = `toast${type === "error" ? " error" : ""}`;
  toast.textContent = message;
  $("#toast-region").append(toast);
  window.setTimeout(() => toast.remove(), 4000);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${response.status}).`);
  }
  return response.status === 204 ? null : response.json();
}

function setMarketStatus(message, online, mode = "live") {
  const demo = online && mode === "demo";
  $("#market-status").textContent = message;
  $(".status-dot").classList.toggle("offline", !online);
  $(".status-dot").classList.toggle("demo", demo);
  $(".live-pill").classList.toggle("offline", !online);
  $(".live-pill").classList.toggle("demo", demo);
  $("#live-label").textContent = !online ? "OFFLINE" : demo ? "DEMO" : "LIVE";
}

function sentimentFor(symbol) {
  try {
    return localStorage.getItem(`sentiment:${symbol}`) === "bullish";
  } catch (error) {
    console.warn("Sentiment preference could not be read:", error.message);
    return false;
  }
}

function renderQuotes(quotes) {
  const grid = $("#stock-grid");
  if (!quotes.length) {
    grid.innerHTML = '<div class="loading-card">No market quotes available right now.</div>';
    return;
  }
  for (const quote of quotes) state.quotes.set(quote.symbol, quote);
  const preferred = [...DEFAULT_SYMBOLS];
  for (const item of state.watchlist) {
    if (!preferred.includes(item.symbol) && state.quotes.has(item.symbol)) preferred.push(item.symbol);
  }
  const visible = preferred
    .map((symbol) => state.quotes.get(symbol))
    .filter(Boolean)
    .slice(0, 6);

  grid.innerHTML = visible.map((quote) => {
    const bullish = sentimentFor(quote.symbol);
    const up = quote.changePercent >= 0;
    const bars = Array.from({ length: 10 }, (_, index) => {
      const height = 5 + ((Math.sin(index * 2.1 + quote.price) + 1) * 8);
      return `<i style="height:${height.toFixed(0)}px"></i>`;
    }).join("");
    return `<article class="stock-card ${bullish ? "bullish" : "bearish"} ${up ? "" : "down"} ${state.selectedSymbol === quote.symbol ? "selected" : ""}" data-symbol="${escapeHtml(quote.symbol)}" tabindex="0" role="button" aria-label="View ${escapeHtml(quote.symbol)} chart">
      <div class="stock-top"><div><div class="ticker">${escapeHtml(quote.symbol)}</div><div class="company-name">${escapeHtml(quote.companyName || companyName(quote.symbol))}</div></div>
      <button class="sentiment-toggle" type="button" role="switch" aria-checked="${bullish}" aria-label="Mark ${escapeHtml(quote.symbol)} as bullish"></button></div>
      <div class="stock-price">${formatPrice(quote.price)}</div>
      <div class="stock-bottom"><span class="stock-change ${up ? "positive" : "negative"}">${formatChange(quote.changePercent)}</span><span class="stock-spark" aria-hidden="true">${bars}</span></div>
    </article>`;
  }).join("");
  $("#last-updated").textContent = state.marketMode === "demo"
    ? "Sample values · not live"
    : `Updated ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  populateChartSymbols();
  renderWatchlist();
  renderPortfolio();
}

async function loadQuotes() {
  try {
    const symbols = [...new Set([
      ...DEFAULT_SYMBOLS,
      ...state.watchlist.map((item) => item.symbol),
      ...state.portfolio.map((item) => item.symbol),
      ...state.alerts.map((item) => item.symbol)
    ])].slice(0, 12);
    const result = await api(`/api/market/quotes?symbols=${encodeURIComponent(symbols.join(","))}`);
    state.marketMode = result.mode || "live";
    renderQuotes(result.quotes);
    const failures = result.errors || [];
    const statusMessage = state.marketMode === "demo"
      ? "Synthetic samples · not live"
      : failures.length
        ? `${result.quotes.length} symbols live · ${failures.length} unavailable`
        : "Live quotes active";
    setMarketStatus(statusMessage, result.quotes.length > 0, state.marketMode);
    $("#demo-notice").classList.toggle("hidden", state.marketMode !== "demo");
    $("#alert-footnote").textContent = state.marketMode === "demo"
      ? "Demo mode: alerts compare against sample values only."
      : "Alerts trigger when a live quote crosses your target.";
    if (!result.quotes.length && failures.length) showToast(failures[0].error, "error");
    if (state.alerts.length) await loadAlerts();
  } catch (error) {
    setMarketStatus("Live quotes unavailable", false);
    $("#stock-grid").innerHTML = `<div class="loading-card">${escapeHtml(error.message)}</div>`;
  }
}

function populateChartSymbols() {
  const symbols = [...new Set([
    ...DEFAULT_SYMBOLS,
    ...state.watchlist.map((item) => item.symbol),
    ...state.portfolio.map((item) => item.symbol),
    ...state.alerts.map((item) => item.symbol)
  ])].slice(0, 12);
  const select = $("#chart-symbol");
  const current = state.selectedSymbol;
  select.innerHTML = symbols.map((symbol) => `<option value="${escapeHtml(symbol)}">${escapeHtml(symbol)}</option>`).join("");
  if (!symbols.includes(current) && symbols.length) state.selectedSymbol = symbols[0];
  select.value = state.selectedSymbol;
  updateChartHeading();
}

function updateChartHeading() {
  $("#chart-title").innerHTML = `${escapeHtml(state.selectedSymbol)} <span>${escapeHtml(companyName(state.selectedSymbol))}</span>`;
  const quote = state.quotes.get(state.selectedSymbol);
  if (quote) {
    $("#chart-price").textContent = formatPrice(quote.price);
    const change = $("#chart-change");
    change.textContent = `${quote.change >= 0 ? "+" : ""}${formatPrice(quote.change)} (${formatChange(quote.changePercent)}) today`;
    change.className = quote.change >= 0 ? "positive" : "negative";
  } else {
    $("#chart-price").textContent = "—";
    $("#chart-change").textContent = "Historical market prices";
    $("#chart-change").className = "";
  }
}

function rangeStart(range, now) {
  const date = new Date(now);
  if (range === "1D") date.setDate(date.getDate() - 1);
  else if (range === "1W") date.setDate(date.getDate() - 7);
  else if (range === "1M") date.setMonth(date.getMonth() - 1);
  else if (range === "3M") date.setMonth(date.getMonth() - 3);
  else if (range === "5Y") date.setFullYear(date.getFullYear() - 5);
  else date.setFullYear(date.getFullYear() - 1);
  return Math.floor(date.getTime() / 1000);
}

function chartResolution(range) {
  return range === "1D" ? "5" : "D";
}

function createChart() {
  const element = $("#chart");
  if (!window.LightweightCharts) {
    $("#chart-message").textContent = "Chart library could not be loaded. Check your internet connection.";
    return;
  }
  state.chart = LightweightCharts.createChart(element, {
    width: element.clientWidth,
    height: element.clientHeight,
    layout: { background: { color: "#151b17" }, textColor: "#839087", fontFamily: "DM Sans, sans-serif", fontSize: 10 },
    grid: { vertLines: { color: "#202a23" }, horzLines: { color: "#202a23" } },
    rightPriceScale: { borderColor: "#2b372f", scaleMargins: { top: .12, bottom: .1 } },
    timeScale: { borderColor: "#2b372f", timeVisible: true, secondsVisible: false, rightOffset: 3 },
    crosshair: {
      vertLine: { color: "#718b78", labelBackgroundColor: "#28392e" },
      horzLine: { color: "#718b78", labelBackgroundColor: "#28392e" }
    },
    handleScroll: { mouseWheel: true, pressedMouseMove: true },
    handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true }
  });
  state.candleSeries = state.chart.addCandlestickSeries({
    upColor: "#70dc9b", downColor: "#f27b78",
    borderUpColor: "#70dc9b", borderDownColor: "#f27b78",
    wickUpColor: "#70dc9b", wickDownColor: "#f27b78"
  });
  new ResizeObserver(() => {
    if (state.chart) state.chart.applyOptions({ width: element.clientWidth, height: element.clientHeight });
  }).observe(element);
}

async function loadCandles() {
  if (!state.candleSeries) return;
  const requestedSymbol = state.selectedSymbol;
  const requestedRange = state.range;
  const message = $("#chart-message");
  message.textContent = "Loading historical prices…";
  message.classList.remove("hidden");
  const now = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams({
    symbol: requestedSymbol,
    resolution: chartResolution(requestedRange),
    from: String(rangeStart(requestedRange, Date.now())),
    to: String(now)
  });
  try {
    const result = await api(`/api/market/candles?${params}`);
    if (requestedSymbol !== state.selectedSymbol || requestedRange !== state.range) return;
    if (!result.candles.length) throw new Error("No historical prices for this symbol and time range.");
    state.candleSeries.setData(result.candles);
    state.chart.timeScale().fitContent();
    $("#chart-source").textContent = result.mode === "demo" ? "Synthetic sample candles · not live" : "Finnhub";
    message.classList.add("hidden");
  } catch (error) {
    if (requestedSymbol !== state.selectedSymbol || requestedRange !== state.range) return;
    state.candleSeries.setData([]);
    message.textContent = error.message;
    message.classList.remove("hidden");
  }
}

function renderWatchlist() {
  const list = $("#watchlist-list");
  $("#watchlist-count").textContent = state.watchlist.length;
  if (!state.watchlist.length) {
    list.innerHTML = '<p class="empty-state">Add a symbol to start your watchlist.</p>';
    return;
  }
  list.innerHTML = state.watchlist.map((item) => {
    const quote = state.quotes.get(item.symbol);
    const change = quote ? quote.changePercent : null;
    return `<div class="list-row"><button class="list-asset text-button" data-chart-symbol="${escapeHtml(item.symbol)}" type="button"><strong>${escapeHtml(item.symbol)}</strong><small>${escapeHtml(item.companyName || companyName(item.symbol))}</small></button>
      <span class="list-price"><strong>${quote ? formatPrice(quote.price) : "—"}</strong><small class="${change === null ? "" : change >= 0 ? "positive" : "negative"}">${change === null ? "Quote pending" : formatChange(change)}</small></span>
      <button class="delete-button" type="button" data-delete-watchlist="${item.id}" aria-label="Remove ${escapeHtml(item.symbol)}">×</button></div>`;
  }).join("");
}

function renderPortfolio() {
  const body = $("#portfolio-body");
  $("#portfolio-count").textContent = state.portfolio.length;
  if (!state.portfolio.length) {
    body.innerHTML = '<tr><td class="table-empty" colspan="7">Your portfolio is empty. Add a holding to get started.</td></tr>';
    return;
  }
  body.innerHTML = state.portfolio.map((item) => {
    const quote = state.quotes.get(item.symbol);
    const quantity = Number(item.quantity);
    const entry = Number(item.entryPrice);
    const price = quote ? quote.price : null;
    const value = price === null ? null : price * quantity;
    const changeClass = quote ? (quote.changePercent >= 0 ? "positive" : "negative") : "";
    return `<tr><td><span class="asset-cell"><span class="asset-avatar">${escapeHtml(item.symbol.slice(0, 1))}</span><span><strong>${escapeHtml(item.symbol)}</strong><small>${escapeHtml(item.companyName || companyName(item.symbol))}</small></span></span></td>
      <td>${quantity.toLocaleString("en-US", { maximumFractionDigits: 4 })}</td><td>${formatPrice(entry)}</td>
      <td>${price === null ? "—" : formatPrice(price)}</td><td class="${changeClass}">${quote ? formatChange(quote.changePercent) : "—"}</td>
      <td>${value === null ? "—" : formatPrice(value)}</td><td><button class="delete-button" type="button" data-delete-portfolio="${item.id}" aria-label="Remove ${escapeHtml(item.symbol)} holding">×</button></td></tr>`;
  }).join("");
}

function renderAlerts() {
  const list = $("#alerts-list");
  $("#alerts-count").textContent = state.alerts.length;
  if (!state.alerts.length) {
    list.innerHTML = '<p class="empty-state">No alerts yet. Set a target to stay in the loop.</p>';
    return;
  }
  list.innerHTML = state.alerts.map((alert) => `<div class="alert-row">
    <span class="alert-copy"><strong>${escapeHtml(alert.symbol)}</strong> ${alert.condition === "above" ? "above" : "below"} ${formatPrice(alert.targetPrice)}${alert.isTriggered ? '<span class="triggered-label">TRIGGERED</span>' : ""}</span>
    <button class="delete-button" type="button" data-delete-alert="${alert.id}" aria-label="Remove ${escapeHtml(alert.symbol)} alert">×</button></div>`).join("");
}

async function loadWatchlist() {
  try {
    state.watchlist = await api("/api/watchlist");
    renderWatchlist();
  } catch (error) {
    $("#watchlist-list").innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
  }
}

async function loadPortfolio() {
  try {
    state.portfolio = await api("/api/portfolio");
    renderPortfolio();
  } catch (error) {
    $("#portfolio-body").innerHTML = `<tr><td class="table-empty" colspan="7">${escapeHtml(error.message)}</td></tr>`;
  }
}

async function loadAlerts() {
  try {
    state.alerts = await api("/api/alerts");
    renderAlerts();
  } catch (error) {
    $("#alerts-list").innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
  }
}

async function handleSubmit(form, endpoint, payload, afterSave, successMessage) {
  try {
    await api(endpoint, { method: "POST", body: JSON.stringify(payload) });
    form.reset();
    form.classList.add("hidden");
    await afterSave();
    showToast(successMessage);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function updateClock() {
  $("#market-clock").textContent = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "short"
  }).format(new Date());
  $("#today-label").textContent = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", year: "numeric"
  }).format(new Date()).toUpperCase();
}

function bindEvents() {
  $("#refresh-button").addEventListener("click", async () => {
    await loadQuotes();
    await Promise.all([loadWatchlist(), loadPortfolio(), loadAlerts()]);
    await loadCandles();
  });
  $("#stock-grid").addEventListener("click", (event) => {
    const toggle = event.target.closest(".sentiment-toggle");
    if (toggle) {
      event.stopPropagation();
      const card = toggle.closest(".stock-card");
      const symbol = card.dataset.symbol;
      const next = toggle.getAttribute("aria-checked") !== "true";
      try {
        localStorage.setItem(`sentiment:${symbol}`, next ? "bullish" : "bearish");
      } catch (error) {
        showToast(`Could not save sentiment preference: ${error.message}`, "error");
        return;
      }
      renderQuotes([...state.quotes.values()]);
      return;
    }
    const card = event.target.closest(".stock-card");
    if (card) {
      state.selectedSymbol = card.dataset.symbol;
      $("#chart-symbol").value = state.selectedSymbol;
      updateChartHeading();
      renderQuotes([...state.quotes.values()]);
      loadCandles();
    }
  });
  $("#stock-grid").addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && event.target.classList.contains("stock-card")) {
      event.preventDefault();
      event.target.click();
    }
  });
  $("#chart-symbol").addEventListener("change", (event) => {
    state.selectedSymbol = event.target.value;
    updateChartHeading();
    renderQuotes([...state.quotes.values()]);
    loadCandles();
  });
  document.querySelectorAll("[data-range]").forEach((button) => {
    button.addEventListener("click", () => {
      state.range = button.dataset.range;
      document.querySelectorAll("[data-range]").forEach((tab) => tab.classList.toggle("selected", tab === button));
      loadCandles();
    });
  });
  document.querySelectorAll("[data-open-form]").forEach((button) => {
    button.addEventListener("click", () => {
      const form = document.getElementById(button.dataset.openForm);
      form.classList.toggle("hidden");
      const input = form.querySelector("input");
      if (!form.classList.contains("hidden") && input) input.focus();
    });
  });
  $("#watchlist-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const symbol = new FormData(event.currentTarget).get("symbol").trim().toUpperCase();
    handleSubmit(event.currentTarget, "/api/watchlist", { symbol }, async () => {
      await loadWatchlist();
      await loadQuotes();
    }, `${symbol} added to your watchlist.`);
  });
  $("#portfolio-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const symbol = data.get("symbol").trim().toUpperCase();
    handleSubmit(event.currentTarget, "/api/portfolio", {
      symbol, quantity: data.get("quantity"), entryPrice: data.get("entryPrice")
    }, async () => {
      await loadPortfolio();
      await loadQuotes();
    }, `${symbol} added to your portfolio.`);
  });
  $("#alert-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const symbol = data.get("symbol").trim().toUpperCase();
    handleSubmit(event.currentTarget, "/api/alerts", {
      symbol, condition: data.get("condition"), targetPrice: data.get("targetPrice")
    }, () => loadAlerts(), `Price alert created for ${symbol}.`);
  });
  document.addEventListener("click", async (event) => {
    const watchlistButton = event.target.closest("[data-delete-watchlist]");
    const portfolioButton = event.target.closest("[data-delete-portfolio]");
    const alertButton = event.target.closest("[data-delete-alert]");
    try {
      if (watchlistButton) {
        await api(`/api/watchlist/${watchlistButton.dataset.deleteWatchlist}`, { method: "DELETE" });
        await loadWatchlist();
        await loadQuotes();
      } else if (portfolioButton) {
        await api(`/api/portfolio/${portfolioButton.dataset.deletePortfolio}`, { method: "DELETE" });
        await loadPortfolio();
      } else if (alertButton) {
        await api(`/api/alerts/${alertButton.dataset.deleteAlert}`, { method: "DELETE" });
        await loadAlerts();
      } else {
        const chartButton = event.target.closest("[data-chart-symbol]");
        if (chartButton) {
          state.selectedSymbol = chartButton.dataset.chartSymbol;
          $("#chart-symbol").value = state.selectedSymbol;
          updateChartHeading();
          loadCandles();
        }
        return;
      }
      showToast("Your changes have been saved.");
    } catch (error) {
      showToast(error.message, "error");
    }
  });
}

async function initialize() {
  updateClock();
  window.setInterval(updateClock, 60_000);
  createChart();
  bindEvents();
  await Promise.all([
    loadWatchlist(),
    loadPortfolio(),
    loadAlerts(),
    loadQuotes(),
    loadCandles()
  ]);
  const hasCustomSymbols = [...state.watchlist, ...state.portfolio, ...state.alerts]
    .some((item) => !DEFAULT_SYMBOLS.includes(item.symbol));
  if (hasCustomSymbols) await loadQuotes();
  window.setInterval(loadQuotes, 30_000);
}

initialize();