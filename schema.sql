CREATE TABLE IF NOT EXISTS stocks (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) UNIQUE NOT NULL,
    company_name VARCHAR(100),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS watchlist (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) UNIQUE NOT NULL REFERENCES stocks(symbol) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS portfolio (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) NOT NULL REFERENCES stocks(symbol),
    quantity DECIMAL(12, 4) NOT NULL CHECK (quantity > 0),
    entry_price DECIMAL(12, 2) NOT NULL CHECK (entry_price > 0),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS price_alerts (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) NOT NULL REFERENCES stocks(symbol),
    target_price DECIMAL(12, 2) NOT NULL CHECK (target_price > 0),
    condition VARCHAR(10) NOT NULL CHECK (condition IN ('above', 'below')),
    is_triggered BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO stocks (symbol, company_name)
SELECT symbol, symbol FROM portfolio
ON CONFLICT (symbol) DO NOTHING;

INSERT INTO stocks (symbol, company_name)
SELECT symbol, symbol FROM price_alerts
ON CONFLICT (symbol) DO NOTHING;

CREATE INDEX IF NOT EXISTS portfolio_symbol_idx ON portfolio(symbol);
CREATE INDEX IF NOT EXISTS price_alerts_symbol_idx ON price_alerts(symbol);
