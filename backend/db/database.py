"""SQLite access for the single default user. Storage only: no prices, no trade rules."""

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Lock
from uuid import uuid4

from .seed import DEFAULT_CASH, DEFAULT_TICKERS, DEFAULT_USER_ID

SCHEMA = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")


def _timestamp(moment: datetime | None = None) -> str:
    """UTC ISO 8601 with fixed-width microseconds, so that text order is time order."""
    moment = moment or datetime.now(UTC)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


class Database:
    """One SQLite connection, shared between threads and guarded by a lock."""

    def __init__(self, path: str | Path) -> None:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = Lock()
        # isolation_level=None: transactions are opened only by _transaction()
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row

    def initialize(self) -> None:
        """Create missing tables and seed the defaults if there is no user profile."""
        with self._lock:
            self._conn.executescript(SCHEMA)
        with self._transaction() as conn:
            profile = conn.execute(
                "SELECT 1 FROM users_profile WHERE id = ?", (DEFAULT_USER_ID,)
            ).fetchone()
            if profile is None:
                self._seed(conn)

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # --- Cash ---

    def get_cash(self) -> float:
        return self._query(
            "SELECT cash_balance FROM users_profile WHERE id = ?", (DEFAULT_USER_ID,)
        )[0]["cash_balance"]

    # --- Watchlist ---

    def get_watchlist(self) -> list[dict]:
        """Entries in insertion order."""
        return self._query(
            "SELECT ticker, added_at FROM watchlist WHERE user_id = ? ORDER BY added_at, rowid",
            (DEFAULT_USER_ID,),
        )

    def add_to_watchlist(self, ticker: str) -> dict | None:
        """Add a ticker and return its entry, or None if it is already present."""
        added_at = _timestamp()
        with self._transaction() as conn:
            if not self._insert_watchlist(conn, ticker, added_at):
                return None
        return {"ticker": ticker, "added_at": added_at}

    def remove_from_watchlist(self, ticker: str) -> bool:
        """Remove a ticker. Returns False if it was not present."""
        with self._transaction() as conn:
            cursor = conn.execute(
                "DELETE FROM watchlist WHERE user_id = ? AND ticker = ?",
                (DEFAULT_USER_ID, ticker),
            )
            return cursor.rowcount > 0

    # --- Positions and trades ---

    def get_positions(self) -> list[dict]:
        return self._query(
            "SELECT ticker, quantity, avg_cost, updated_at FROM positions"
            " WHERE user_id = ? ORDER BY ticker",
            (DEFAULT_USER_ID,),
        )

    def get_position(self, ticker: str) -> dict | None:
        rows = self._query(
            "SELECT ticker, quantity, avg_cost, updated_at FROM positions"
            " WHERE user_id = ? AND ticker = ?",
            (DEFAULT_USER_ID, ticker),
        )
        return rows[0] if rows else None

    def apply_trade(
        self,
        ticker: str,
        side: str,
        quantity: float,
        price: float,
        new_cash: float,
        new_quantity: float,
        new_avg_cost: float,
    ) -> dict:
        """Store the outcome of a trade in one transaction and return the trade.

        The position row is deleted when new_quantity is 0.
        """
        trade = {
            "id": str(uuid4()),
            "ticker": ticker,
            "side": side,
            "quantity": quantity,
            "price": price,
            "executed_at": _timestamp(),
        }
        with self._transaction() as conn:
            conn.execute(
                "UPDATE users_profile SET cash_balance = ? WHERE id = ?",
                (new_cash, DEFAULT_USER_ID),
            )
            if new_quantity == 0:
                conn.execute(
                    "DELETE FROM positions WHERE user_id = ? AND ticker = ?",
                    (DEFAULT_USER_ID, ticker),
                )
            else:
                conn.execute(
                    "INSERT INTO positions (id, user_id, ticker, quantity, avg_cost, updated_at)"
                    " VALUES (?, ?, ?, ?, ?, ?)"
                    " ON CONFLICT (user_id, ticker) DO UPDATE SET quantity = excluded.quantity,"
                    " avg_cost = excluded.avg_cost, updated_at = excluded.updated_at",
                    (
                        str(uuid4()),
                        DEFAULT_USER_ID,
                        ticker,
                        new_quantity,
                        new_avg_cost,
                        trade["executed_at"],
                    ),
                )
            conn.execute(
                "INSERT INTO trades (id, user_id, ticker, side, quantity, price, executed_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    trade["id"],
                    DEFAULT_USER_ID,
                    ticker,
                    side,
                    quantity,
                    price,
                    trade["executed_at"],
                ),
            )
        return trade

    def get_trades(self) -> list[dict]:
        """All trades, newest first."""
        return self._query(
            "SELECT id, ticker, side, quantity, price, executed_at FROM trades"
            " WHERE user_id = ? ORDER BY executed_at DESC, rowid DESC",
            (DEFAULT_USER_ID,),
        )

    # --- Portfolio snapshots ---

    def add_snapshot(self, total_value: float) -> None:
        with self._transaction() as conn:
            conn.execute(
                "INSERT INTO portfolio_snapshots (id, user_id, total_value, recorded_at)"
                " VALUES (?, ?, ?, ?)",
                (str(uuid4()), DEFAULT_USER_ID, total_value, _timestamp()),
            )

    def get_snapshots(self, hours: float = 24) -> list[dict]:
        """Snapshots of the last `hours` hours, oldest first."""
        cutoff = _timestamp(datetime.now(UTC) - timedelta(hours=hours))
        return self._query(
            "SELECT total_value, recorded_at FROM portfolio_snapshots"
            " WHERE user_id = ? AND recorded_at >= ? ORDER BY recorded_at, rowid",
            (DEFAULT_USER_ID, cutoff),
        )

    # --- Chat ---

    def add_chat_message(self, role: str, content: str, actions: dict | None = None) -> None:
        with self._transaction() as conn:
            conn.execute(
                "INSERT INTO chat_messages (id, user_id, role, content, actions, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (
                    str(uuid4()),
                    DEFAULT_USER_ID,
                    role,
                    content,
                    None if actions is None else json.dumps(actions),
                    _timestamp(),
                ),
            )

    def get_chat_messages(self, limit: int = 20) -> list[dict]:
        """The last `limit` messages, oldest first."""
        messages = self._query(
            "SELECT role, content, actions, created_at FROM chat_messages"
            " WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
            (DEFAULT_USER_ID, limit),
        )
        messages.reverse()
        for message in messages:
            if message["actions"] is not None:
                message["actions"] = json.loads(message["actions"])
        return messages

    # --- Reset ---

    def reset(self) -> None:
        """Delete everything and seed the defaults again, in one transaction."""
        with self._transaction() as conn:
            for table in (
                "watchlist",
                "positions",
                "trades",
                "portfolio_snapshots",
                "chat_messages",
            ):
                conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (DEFAULT_USER_ID,))
            conn.execute("DELETE FROM users_profile WHERE id = ?", (DEFAULT_USER_ID,))
            self._seed(conn)

    # --- Internals ---

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        """Hold the lock for one transaction: commit on success, roll back on any error."""
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                yield self._conn
                self._conn.execute("COMMIT")
            except BaseException:
                self._conn.rollback()
                raise

    def _query(self, sql: str, params: tuple) -> list[dict]:
        with self._lock:
            return [dict(row) for row in self._conn.execute(sql, params)]

    def _seed(self, conn: sqlite3.Connection) -> None:
        now = _timestamp()
        conn.execute(
            "INSERT INTO users_profile (id, cash_balance, created_at) VALUES (?, ?, ?)",
            (DEFAULT_USER_ID, DEFAULT_CASH, now),
        )
        for ticker in DEFAULT_TICKERS:
            self._insert_watchlist(conn, ticker, now)

    def _insert_watchlist(self, conn: sqlite3.Connection, ticker: str, added_at: str) -> bool:
        """Insert a watchlist row unless the ticker is already there. Returns whether it was added."""
        cursor = conn.execute(
            "INSERT INTO watchlist (id, user_id, ticker, added_at) VALUES (?, ?, ?, ?)"
            " ON CONFLICT (user_id, ticker) DO NOTHING",
            (str(uuid4()), DEFAULT_USER_ID, ticker, added_at),
        )
        return cursor.rowcount > 0
