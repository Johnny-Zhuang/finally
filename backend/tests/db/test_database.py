"""Tests for the SQLite storage layer."""

import re
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest

from db import DEFAULT_CASH, DEFAULT_TICKERS, Database

TIMESTAMP = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$")
TABLES = {
    "users_profile",
    "watchlist",
    "positions",
    "trades",
    "portfolio_snapshots",
    "chat_messages",
}


@pytest.fixture
def path(tmp_path):
    return tmp_path / "data" / "finally.db"


@pytest.fixture
def db(path):
    database = Database(path)
    database.initialize()
    yield database
    database.close()


@pytest.fixture
def frozen_clock(monkeypatch):
    """Give every row the same timestamp, the worst case for ordering."""
    monkeypatch.setattr("db.database._timestamp", lambda moment=None: "2026-01-01T00:00:00.000000Z")


def run_sql(path, sql, params=()):
    """Read or change the file through a separate connection."""
    conn = sqlite3.connect(path)
    try:
        with conn:
            return conn.execute(sql, params).fetchall()
    finally:
        conn.close()


def table_names(path):
    return {name for (name,) in run_sql(path, "SELECT name FROM sqlite_master WHERE type='table'")}


def buy(db, ticker="AAPL", quantity=10.0, price=190.0, new_cash=8100.0):
    return db.apply_trade(ticker, "buy", quantity, price, new_cash, quantity, price)


def fill(db):
    """Put something in every table."""
    buy(db)
    db.add_to_watchlist("PYPL")
    db.add_snapshot(10000.0)
    db.add_chat_message("user", "hello")


def contents(db):
    return (
        db.get_cash(),
        db.get_watchlist(),
        db.get_positions(),
        db.get_trades(),
        db.get_snapshots(),
        db.get_chat_messages(),
    )


class TestInitialize:
    def test_creates_directory_tables_and_seed_data(self, db, path):
        assert path.exists()
        assert table_names(path) == TABLES
        assert db.get_cash() == DEFAULT_CASH == 10000.0
        assert [entry["ticker"] for entry in db.get_watchlist()] == DEFAULT_TICKERS
        assert db.get_positions() == []
        assert db.get_trades() == []
        assert db.get_snapshots() == []
        assert db.get_chat_messages() == []

    def test_is_idempotent(self, db):
        fill(db)
        before = contents(db)
        db.initialize()
        assert contents(db) == before

    def test_does_not_reseed_an_emptied_watchlist(self, db, path):
        for ticker in DEFAULT_TICKERS:
            db.remove_from_watchlist(ticker)
        db.close()

        reopened = Database(path)
        reopened.initialize()
        assert reopened.get_watchlist() == []
        reopened.close()

    def test_recreates_a_missing_table_and_keeps_other_data(self, db, path):
        buy(db)
        db.close()
        run_sql(path, "DROP TABLE chat_messages")

        reopened = Database(path)
        reopened.initialize()
        assert table_names(path) == TABLES
        assert reopened.get_chat_messages() == []
        assert reopened.get_cash() == 8100.0
        reopened.close()

    def test_recreates_a_missing_profile_table_with_an_existing_watchlist(self, db, path):
        db.close()
        run_sql(path, "DROP TABLE users_profile")

        reopened = Database(path)
        reopened.initialize()
        assert reopened.get_cash() == DEFAULT_CASH
        assert len(reopened.get_watchlist()) == len(DEFAULT_TICKERS)
        reopened.close()

    def test_initializes_an_empty_file(self, tmp_path):
        path = tmp_path / "empty.db"
        path.touch()
        database = Database(str(path))
        database.initialize()
        assert database.get_cash() == DEFAULT_CASH
        database.close()

    def test_data_survives_close_and_reopen(self, db, path):
        fill(db)
        before = contents(db)
        db.close()

        reopened = Database(path)
        reopened.initialize()
        assert contents(reopened) == before
        reopened.close()


class TestWatchlist:
    def test_add_returns_the_stored_entry_and_appends_it(self, db):
        entry = db.add_to_watchlist("AMD")
        assert set(entry) == {"ticker", "added_at"}
        assert entry["ticker"] == "AMD"
        assert TIMESTAMP.match(entry["added_at"])
        assert db.get_watchlist()[-1] == entry

    def test_add_duplicate_returns_none(self, db):
        before = db.get_watchlist()
        assert db.add_to_watchlist("AAPL") is None
        assert db.get_watchlist() == before

    def test_remove(self, db):
        assert db.remove_from_watchlist("AAPL") is True
        assert db.remove_from_watchlist("AAPL") is False
        assert "AAPL" not in [entry["ticker"] for entry in db.get_watchlist()]

    def test_removed_ticker_goes_to_the_end_when_added_again(self, db, frozen_clock):
        db.reset()
        db.remove_from_watchlist("AAPL")
        db.add_to_watchlist("AAPL")
        tickers = [entry["ticker"] for entry in db.get_watchlist()]
        assert tickers == DEFAULT_TICKERS[1:] + ["AAPL"]


class TestApplyTrade:
    def test_buy_stores_cash_position_and_trade(self, db):
        trade = buy(db)
        assert set(trade) == {"id", "ticker", "side", "quantity", "price", "executed_at"}
        assert TIMESTAMP.match(trade["executed_at"])
        assert db.get_cash() == 8100.0
        assert db.get_trades() == [trade]
        position = {
            "ticker": "AAPL",
            "quantity": 10.0,
            "avg_cost": 190.0,
            "updated_at": trade["executed_at"],
        }
        assert db.get_position("AAPL") == position
        assert db.get_positions() == [position]

    def test_second_trade_updates_the_same_position(self, db):
        buy(db)
        trade = db.apply_trade("AAPL", "buy", 2.5, 200.0, 7600.0, 12.5, 192.0)
        [position] = db.get_positions()
        assert position["quantity"] == 12.5
        assert position["avg_cost"] == 192.0
        assert position["updated_at"] == trade["executed_at"]

    def test_selling_everything_deletes_the_position(self, db):
        buy(db)
        db.apply_trade("AAPL", "sell", 10.0, 200.0, 10100.0, 0, 190.0)
        assert db.get_position("AAPL") is None
        assert db.get_positions() == []
        assert db.get_cash() == 10100.0
        assert len(db.get_trades()) == 2

    def test_positions_are_ordered_by_ticker(self, db):
        for ticker in ("TSLA", "AAPL", "MSFT"):
            buy(db, ticker)
        assert [p["ticker"] for p in db.get_positions()] == ["AAPL", "MSFT", "TSLA"]

    def test_unknown_position_is_none(self, db):
        assert db.get_position("AAPL") is None

    def test_failure_rolls_back_cash_and_position(self, db):
        buy(db)
        before = contents(db)
        # The CHECK on trades.side fails on the last statement, after cash and position are written.
        with pytest.raises(sqlite3.IntegrityError):
            db.apply_trade("AAPL", "hold", 5.0, 200.0, 1.0, 15.0, 193.0)
        assert contents(db) == before

    def test_failure_restores_a_deleted_position(self, db):
        buy(db)
        with pytest.raises(sqlite3.IntegrityError):
            db.apply_trade("AAPL", "hold", 10.0, 200.0, 1.0, 0, 190.0)
        assert db.get_position("AAPL")["quantity"] == 10.0

    def test_usable_after_a_failure(self, db):
        with pytest.raises(sqlite3.IntegrityError):
            db.apply_trade("AAPL", "hold", 1.0, 1.0, 1.0, 1.0, 1.0)
        buy(db)
        assert db.get_cash() == 8100.0


class TestOrdering:
    """Rows with equal timestamps still come back in insertion order."""

    def test_trades_newest_first(self, db, frozen_clock):
        ids = [buy(db)["id"] for _ in range(20)]
        assert [trade["id"] for trade in db.get_trades()] == ids[::-1]

    def test_chat_messages_oldest_first(self, db, frozen_clock):
        for i in range(20):
            db.add_chat_message("user", str(i))
        assert [m["content"] for m in db.get_chat_messages()] == [str(i) for i in range(20)]

    def test_snapshots_oldest_first(self, db, frozen_clock):
        for i in range(20):
            db.add_snapshot(i)
        assert [s["total_value"] for s in db.get_snapshots()] == list(range(20))

    def test_real_clock(self, db):
        ids = [buy(db)["id"] for _ in range(20)]
        assert [trade["id"] for trade in db.get_trades()] == ids[::-1]


class TestSnapshots:
    def test_shape(self, db):
        db.add_snapshot(10007.3)
        [snapshot] = db.get_snapshots()
        assert set(snapshot) == {"total_value", "recorded_at"}
        assert snapshot["total_value"] == 10007.3
        assert TIMESTAMP.match(snapshot["recorded_at"])

    def test_cutoff(self, db, path):
        now = datetime.now(UTC)
        for value, age in (
            (3.0, timedelta(minutes=30)),
            (1.0, timedelta(hours=24, minutes=1)),
            (2.0, timedelta(hours=23, minutes=59)),
        ):
            run_sql(
                path,
                "INSERT INTO portfolio_snapshots (id, total_value, recorded_at) VALUES (?, ?, ?)",
                (str(value), value, (now - age).strftime("%Y-%m-%dT%H:%M:%S.%fZ")),
            )
        assert [s["total_value"] for s in db.get_snapshots()] == [2.0, 3.0]
        assert [s["total_value"] for s in db.get_snapshots(hours=1)] == [3.0]
        assert [s["total_value"] for s in db.get_snapshots(hours=48)] == [1.0, 2.0, 3.0]


class TestChatMessages:
    def test_actions_round_trip(self, db):
        actions = {
            "trades": [
                {"ticker": "AAPL", "price": None, "status": "failed", "error": "Zu teuer €"}
            ],
            "watchlist_changes": [],
        }
        db.add_chat_message("user", "buy")
        db.add_chat_message("assistant", "ok", actions)
        user, assistant = db.get_chat_messages()
        assert set(user) == {"role", "content", "actions", "created_at"}
        assert (user["role"], user["content"], user["actions"]) == ("user", "buy", None)
        assert assistant["actions"] == actions
        assert TIMESTAMP.match(user["created_at"])

    def test_no_actions_are_stored_as_null(self, db, path):
        db.add_chat_message("user", "hello")
        assert run_sql(path, "SELECT actions FROM chat_messages") == [(None,)]

    def test_returns_the_last_messages_oldest_first(self, db):
        for i in range(25):
            db.add_chat_message("user", str(i))
        assert [m["content"] for m in db.get_chat_messages()] == [str(i) for i in range(5, 25)]
        assert [m["content"] for m in db.get_chat_messages(limit=2)] == ["23", "24"]


class TestReset:
    def test_returns_to_the_seeded_state(self, db):
        fill(db)
        db.remove_from_watchlist("AAPL")
        db.reset()
        assert db.get_cash() == DEFAULT_CASH
        assert [entry["ticker"] for entry in db.get_watchlist()] == DEFAULT_TICKERS
        assert contents(db)[2:] == ([], [], [], [])

    def test_failure_rolls_back_everything(self, db, monkeypatch):
        fill(db)
        before = contents(db)
        # A ticker of None violates NOT NULL during reseeding, after all the deletes.
        monkeypatch.setattr("db.database.DEFAULT_TICKERS", ["AAPL", None])
        with pytest.raises(sqlite3.IntegrityError):
            db.reset()
        assert contents(db) == before


class TestThreads:
    def test_concurrent_reads_and_writes(self, db):
        def work(i):
            db.add_snapshot(i)
            buy(db, f"T{i}")
            db.add_chat_message("user", str(i))
            db.get_trades()
            return db.get_position(f"T{i}")["ticker"]

        with ThreadPoolExecutor(max_workers=8) as pool:
            assert list(pool.map(work, range(100))) == [f"T{i}" for i in range(100)]

        assert len(db.get_trades()) == 100
        assert len(db.get_positions()) == 100
        assert len(db.get_snapshots()) == 100
        assert len(db.get_chat_messages(limit=1000)) == 100

    def test_only_one_thread_adds_a_ticker(self, db):
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: db.add_to_watchlist("AMD"), range(32)))
        assert sum(result is not None for result in results) == 1
