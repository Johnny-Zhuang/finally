"""SSE stream: event format, change detection and router isolation."""

import json

from app.market import PriceCache, create_stream_router
from app.market.stream import _generate_events


class FakeRequest:
    client = None

    def __init__(self, polls):
        self.polls = polls

    async def is_disconnected(self):
        self.polls -= 1
        return self.polls < 0


async def test_sends_retry_then_one_batch_per_change():
    cache = PriceCache()
    cache.update("AAPL", 191.0, open_price=190.0)
    cache.update("MSFT", 420.0)
    events = [e async for e in _generate_events(cache, FakeRequest(polls=3), interval=0)]

    assert events[0] == "retry: 1000\n\n"
    assert len(events) == 2  # Nothing changed on polls 2 and 3
    payload = json.loads(events[1].removeprefix("data: "))
    assert payload == {t: cache.get(t).to_dict() for t in ("AAPL", "MSFT")}


def test_each_router_is_independent():
    first = create_stream_router(PriceCache())
    second = create_stream_router(PriceCache())
    assert first is not second
    assert len(first.routes) == len(second.routes) == 1
