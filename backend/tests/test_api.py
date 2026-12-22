"""The whole application through HTTP, with the simulator and the mock LLM."""

import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import main
from app.market.massive_client import MassiveDataSource
from db import DEFAULT_TICKERS, Database


@pytest.fixture
def environment(tmp_path, monkeypatch):
    """Isolated from the developer's .env, database and static build."""
    monkeypatch.setattr(main, "load_dotenv", lambda path: None)
    monkeypatch.setenv("DB_PATH", str(tmp_path / "data" / "test.db"))
    monkeypatch.setenv("STATIC_DIR", str(tmp_path / "static"))
    monkeypatch.setenv("LLM_MOCK", "true")
    monkeypatch.delenv("MASSIVE_API_KEY", raising=False)
    return tmp_path


@pytest.fixture
def client(environment):
    with TestClient(main.create_app()) as client:
        yield client


def buy(client, ticker="AAPL", quantity=1):
    body = {"ticker": ticker, "quantity": quantity, "side": "buy"}
    return client.post("/api/portfolio/trade", json=body)


def test_health(client):
    assert client.get("/api/health").json() == {"status": "ok"}


def test_fresh_start(client):
    assert client.get("/api/portfolio").json() == {
        "cash_balance": 10000.0,
        "positions_value": 0,
        "total_value": 10000.0,
        "unrealized_pnl": 0,
        "positions": [],
    }
    tickers = client.get("/api/watchlist").json()["tickers"]
    assert [t["ticker"] for t in tickers] == DEFAULT_TICKERS
    assert tickers[0].keys() == {"ticker", "price", "open_price", "day_change_percent", "added_at"}
    snapshots = client.get("/api/portfolio/history").json()["snapshots"]
    assert [s["total_value"] for s in snapshots] == [10000.0]
    assert client.get("/api/portfolio/trades").json() == {"trades": []}


def test_trade_and_history(client):
    response = buy(client, quantity=1.5)
    assert response.status_code == 200
    assert response.json().keys() == {"trade", "cash_balance"}
    buy(client, "MSFT")

    trades = client.get("/api/portfolio/trades").json()["trades"]
    assert [t["ticker"] for t in trades] == ["MSFT", "AAPL"]
    assert len(client.get("/api/portfolio/history").json()["snapshots"]) == 3
    assert client.get("/api/portfolio").json()["positions"][0]["quantity"] == 1.5


def test_watchlist_routes(client):
    response = client.post("/api/watchlist", json={"ticker": "pypl"})
    assert response.status_code == 201
    assert response.json()["ticker"] == "PYPL"
    response = client.delete("/api/watchlist/pypl")
    assert (response.status_code, response.json()) == (200, {"ticker": "PYPL"})


def test_reset(client):
    buy(client)
    response = client.post("/api/portfolio/reset")
    assert response.status_code == 200
    assert response.json() == client.get("/api/portfolio").json()
    assert response.json()["cash_balance"] == 10000.0


def test_chat_is_wired(client):
    response = client.post("/api/chat", json={"message": "Buy something"})
    assert response.status_code == 200
    assert response.json()["trades"][0]["status"] == "executed"
    assert client.get("/api/portfolio").json()["positions"][0]["ticker"] == "AAPL"


@pytest.mark.parametrize(
    ("method", "path", "body", "status", "message"),
    [
        ("POST", "/portfolio/trade", {"ticker": "AAPL", "quantity": 0, "side": "buy"}, 400, "Quantity must be greater than 0"),
        ("POST", "/portfolio/trade", {"ticker": "XYZQ", "quantity": 1, "side": "buy"}, 400, "Unknown ticker: XYZQ"),
        ("POST", "/portfolio/trade", {"ticker": "AAPL", "quantity": 1, "side": "sell"}, 400, "Insufficient shares"),
        ("POST", "/portfolio/trade", {"ticker": "AAPL", "side": "buy"}, 400, "quantity: Field required"),
        ("POST", "/portfolio/trade", None, 400, "Field required"),
        ("POST", "/watchlist", {"ticker": "AAPL"}, 400, "AAPL is already on the watchlist"),
        ("POST", "/watchlist", {"ticker": "XYZQ"}, 400, "Unknown ticker: XYZQ"),
        ("DELETE", "/watchlist/PYPL", None, 404, "PYPL is not on the watchlist"),
        ("GET", "/nope", None, 404, "Not Found"),
        ("POST", "/nope/deeper", {}, 404, "Not Found"),
    ],
)  # fmt: skip
def test_errors(client, method, path, body, status, message):
    response = client.request(method, f"/api{path}", json=body)
    assert (response.status_code, response.json()) == (status, {"error": message})


@pytest.mark.parametrize(
    "content", ["not json", '{"ticker": "AAPL", "quantity": NaN, "side": "buy"}']
)
def test_malformed_body_uses_error_shape(client, content):
    response = client.post(
        "/api/portfolio/trade", content=content, headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 400
    assert response.json().keys() == {"error"}


def test_static_files_are_served_without_hiding_the_api(environment):
    static = environment / "static"
    static.mkdir()
    (static / "index.html").write_text("<h1>FinAlly</h1>")
    with TestClient(main.create_app()) as client:
        assert client.get("/").text == "<h1>FinAlly</h1>"
        assert client.get("/api/health").json() == {"status": "ok"}
        assert client.get("/api/nope").json() == {"error": "Not Found"}
        assert client.get("/missing.js").status_code == 404


def test_restart_keeps_data_and_tracks_held_tickers(environment):
    with TestClient(main.create_app()) as client:
        buy(client, "PYPL")
        client.delete("/api/watchlist/NFLX")
    with TestClient(main.create_app()) as client:
        position = client.get("/api/portfolio").json()["positions"][0]
        assert position["ticker"] == "PYPL"
        assert len(client.get("/api/watchlist").json()["tickers"]) == 9
        # An untracked ticker would have no price and be rejected
        assert buy(client, "PYPL").status_code == 200


def test_snapshots_are_recorded_periodically_and_survive_an_error(environment, monkeypatch):
    monkeypatch.setattr(main, "SNAPSHOT_INTERVAL", 0.01)
    add_snapshot, calls = Database.add_snapshot, []

    def flaky(self, total_value):
        calls.append(total_value)
        if len(calls) == 2:
            raise sqlite3.OperationalError("disk I/O error")
        add_snapshot(self, total_value)

    monkeypatch.setattr(Database, "add_snapshot", flaky)
    with TestClient(main.create_app()) as client:
        while len(calls) < 5:
            assert client.get("/api/health").status_code == 200
        assert len(client.get("/api/portfolio/history").json()["snapshots"]) >= 3


def _snapshot(ticker, price):
    return SimpleNamespace(
        ticker=ticker,
        last_trade=SimpleNamespace(price=price, timestamp=1765280000000),
        prev_day=SimpleNamespace(close=100.0),
    )


@pytest.mark.parametrize("api_down", [False, True])
def test_massive_startup_survives_unpriceable_tickers(environment, monkeypatch, api_down):
    def fetch(self):
        if api_down:
            raise ConnectionError("no network")
        return [_snapshot(t, 110.0) for t in self._tickers if t != "TSLA"] + [
            _snapshot("TSLA", None)
        ]

    monkeypatch.setenv("MASSIVE_API_KEY", "test-key")
    monkeypatch.setattr(MassiveDataSource, "_fetch_snapshots", fetch)
    with TestClient(main.create_app()) as client:
        prices = {t["ticker"]: t["price"] for t in client.get("/api/watchlist").json()["tickers"]}
        assert prices["TSLA"] is None
        assert prices["AAPL"] == (None if api_down else 110.0)
        assert buy(client, "TSLA").json() == {"error": "No price available for TSLA"}
