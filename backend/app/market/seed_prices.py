"""Seed prices and per-ticker parameters for the market simulator."""

# (seed price, annualized volatility sigma, annualized drift mu, correlation group)
_UNIVERSE: dict[str, tuple[float, float, float, str]] = {
    # Default watchlist
    "AAPL": (190.00, 0.22, 0.05, "tech"),
    "GOOGL": (175.00, 0.25, 0.05, "tech"),
    "MSFT": (420.00, 0.20, 0.05, "tech"),
    "AMZN": (185.00, 0.28, 0.05, "tech"),
    "TSLA": (250.00, 0.50, 0.03, "tech"),  # High volatility
    "NVDA": (800.00, 0.40, 0.08, "tech"),  # High volatility, strong drift
    "META": (500.00, 0.30, 0.05, "tech"),
    "JPM": (195.00, 0.18, 0.04, "finance"),
    "V": (280.00, 0.17, 0.04, "finance"),
    "NFLX": (600.00, 0.35, 0.05, "tech"),
    # Additional tech
    "PYPL": (65.00, 0.32, 0.04, "tech"),
    "AMD": (160.00, 0.45, 0.06, "tech"),
    "INTC": (35.00, 0.35, 0.02, "tech"),
    "ORCL": (125.00, 0.24, 0.05, "tech"),
    "CRM": (270.00, 0.28, 0.05, "tech"),
    "ADBE": (500.00, 0.30, 0.05, "tech"),
    "UBER": (70.00, 0.38, 0.05, "tech"),
    "SHOP": (75.00, 0.50, 0.05, "tech"),
    "CSCO": (50.00, 0.18, 0.04, "tech"),
    "IBM": (185.00, 0.20, 0.04, "tech"),
    "QCOM": (170.00, 0.30, 0.05, "tech"),
    "AVGO": (1300.00, 0.32, 0.07, "tech"),
    "SNOW": (160.00, 0.48, 0.05, "tech"),
    "PLTR": (25.00, 0.55, 0.06, "tech"),
    # Finance
    "BAC": (35.00, 0.22, 0.04, "finance"),
    "GS": (450.00, 0.24, 0.05, "finance"),
    "MA": (460.00, 0.18, 0.04, "finance"),
    "WFC": (58.00, 0.22, 0.04, "finance"),
    "C": (62.00, 0.25, 0.04, "finance"),
    "MS": (95.00, 0.24, 0.04, "finance"),
    "AXP": (230.00, 0.22, 0.04, "finance"),
    "BLK": (800.00, 0.22, 0.05, "finance"),
    # Consumer
    "DIS": (110.00, 0.26, 0.04, "consumer"),
    "KO": (62.00, 0.14, 0.03, "consumer"),
    "PEP": (170.00, 0.14, 0.03, "consumer"),
    "WMT": (60.00, 0.16, 0.04, "consumer"),
    "COST": (750.00, 0.18, 0.05, "consumer"),
    "MCD": (270.00, 0.16, 0.04, "consumer"),
    "NKE": (95.00, 0.26, 0.04, "consumer"),
    "SBUX": (90.00, 0.26, 0.04, "consumer"),
    "HD": (350.00, 0.20, 0.04, "consumer"),
    # Healthcare
    "JNJ": (155.00, 0.14, 0.03, "healthcare"),
    "PFE": (28.00, 0.20, 0.02, "healthcare"),
    "UNH": (520.00, 0.20, 0.05, "healthcare"),
    "MRK": (125.00, 0.17, 0.04, "healthcare"),
    "LLY": (780.00, 0.28, 0.07, "healthcare"),
    "ABBV": (170.00, 0.20, 0.04, "healthcare"),
    # Energy
    "XOM": (115.00, 0.22, 0.04, "energy"),
    "CVX": (155.00, 0.22, 0.04, "energy"),
    "COP": (120.00, 0.26, 0.04, "energy"),
}

# Realistic starting prices (also the daily-change baseline `open_price`)
SEED_PRICES: dict[str, float] = {t: v[0] for t, v in _UNIVERSE.items()}

# Per-ticker GBM parameters
# sigma: annualized volatility (higher = more price movement)
# mu: annualized drift / expected return
TICKER_PARAMS: dict[str, dict[str, float]] = {
    t: {"sigma": v[1], "mu": v[2]} for t, v in _UNIVERSE.items()
}

# Default parameters for tickers not in the list above (dynamically added)
DEFAULT_PARAMS: dict[str, float] = {"sigma": 0.25, "mu": 0.05}

# Correlation groups for the simulator's Cholesky decomposition
# Tickers in the same group have higher intra-group correlation
CORRELATION_GROUPS: dict[str, set[str]] = {
    group: {t for t, v in _UNIVERSE.items() if v[3] == group}
    for group in ("tech", "finance", "consumer", "healthcare", "energy")
}

# Correlation coefficients
INTRA_TECH_CORR = 0.6  # Tech stocks move together
INTRA_FINANCE_CORR = 0.5  # Finance stocks move together
CROSS_GROUP_CORR = 0.3  # Between sectors / unknown tickers
INTRA_OTHER_CORR = 0.5  # Consumer / healthcare / energy sectors
TSLA_CORR = 0.3  # TSLA does its own thing


def is_known_ticker(ticker: str) -> bool:
    """Whether a ticker is in the simulator's known universe."""
    return ticker.upper().strip() in SEED_PRICES
