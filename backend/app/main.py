"""FastAPI application: `uvicorn app.main:app`."""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException

from app.api import create_api_router
from app.llm import create_chat_router
from app.market import PriceCache, create_market_data_source, create_stream_router
from app.services import AppError, TradingService
from db import Database

logger = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_ROOT = BACKEND_DIR.parent
SNAPSHOT_INTERVAL = 30.0  # seconds


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Build the services, register the routes that need them, and run the background tasks.

    Routes are registered here rather than in create_app() so that importing this module
    neither reads .env nor opens the database.
    """
    load_dotenv(PROJECT_ROOT / ".env")

    db = Database(os.environ.get("DB_PATH") or PROJECT_ROOT / "db" / "finally.db")
    db.initialize()
    cache = PriceCache()
    source = create_market_data_source(cache)
    trading = TradingService(db, cache, source)

    app.include_router(create_api_router(db, trading))
    app.include_router(create_chat_router(db, trading))
    app.include_router(create_stream_router(cache))
    app.add_api_route(
        "/api/{path:path}",
        _unknown_api_path,
        methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        include_in_schema=False,
    )
    # Last, because a mount at "/" matches everything
    static_dir = Path(os.environ.get("STATIC_DIR") or BACKEND_DIR / "static")
    if static_dir.is_dir():
        app.mount("/", StaticFiles(directory=static_dir, html=True), name="static")

    held = [row["ticker"] for row in db.get_positions()]
    watched = [row["ticker"] for row in db.get_watchlist()]
    await source.start(list(dict.fromkeys(watched + held)))
    trading.record_snapshot()
    snapshots = asyncio.create_task(_record_snapshots(trading), name="portfolio-snapshots")

    yield

    snapshots.cancel()
    await asyncio.gather(snapshots, return_exceptions=True)
    await source.stop()
    db.close()


def create_app() -> FastAPI:
    app = FastAPI(title="FinAlly", lifespan=lifespan)
    app.add_exception_handler(AppError, _handle_app_error)
    app.add_exception_handler(HTTPException, _handle_http_error)
    app.add_exception_handler(RequestValidationError, _handle_validation_error)
    return app


async def _record_snapshots(trading: TradingService) -> None:
    while True:
        await asyncio.sleep(SNAPSHOT_INTERVAL)
        try:
            trading.record_snapshot()
        except Exception:
            logger.exception("Recording a portfolio snapshot failed")


async def _unknown_api_path(path: str) -> None:
    raise HTTPException(404)


async def _handle_app_error(request: Request, exc: AppError) -> JSONResponse:
    return JSONResponse({"error": exc.message}, exc.status_code)


async def _handle_http_error(request: Request, exc: HTTPException) -> JSONResponse:
    return JSONResponse({"error": exc.detail}, exc.status_code, headers=exc.headers)


async def _handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    error = exc.errors()[0]
    field = error["loc"][-1]
    # For a body that is not JSON at all the location is a character offset, not a field
    prefix = f"{field}: " if isinstance(field, str) and field != "body" else ""
    return JSONResponse({"error": f"{prefix}{error['msg']}"}, 400)


app = create_app()
