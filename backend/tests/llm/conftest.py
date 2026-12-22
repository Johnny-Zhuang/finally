"""Runs the real app (database, trading service, simulator) with only the LLM call replaced."""

import json

import pytest
from fastapi.testclient import TestClient

from app.llm import client as llm_client
from app.main import create_app


class FakeLLM:
    """Stands in for the network call: returns `reply` and records the prompts it was sent."""

    def __init__(self) -> None:
        self.reply: str | None = json.dumps({"message": "ok"})
        self.error: Exception | None = None
        self.prompts: list[list[dict]] = []

    def __call__(self, messages: list[dict]) -> str | None:
        self.prompts.append(messages)
        if self.error:
            raise self.error
        return self.reply

    def will_say(self, message="ok", **actions) -> None:
        self.reply = json.dumps({"message": message, **actions})


@pytest.fixture
def llm(monkeypatch):
    fake = FakeLLM()
    monkeypatch.setattr(llm_client, "call_llm", fake)
    return fake


@pytest.fixture
def api(monkeypatch, tmp_path, llm):
    # Set explicitly so that nothing is picked up from the developer's .env
    monkeypatch.setenv("DB_PATH", str(tmp_path / "test.db"))
    monkeypatch.setenv("MASSIVE_API_KEY", "")
    monkeypatch.setenv("LLM_MOCK", "false")
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    with TestClient(create_app()) as test_client:
        yield test_client


@pytest.fixture
def chat(api):
    def send(message="hello") -> dict:
        response = api.post("/api/chat", json={"message": message})
        assert response.status_code == 200, response.text
        return response.json()

    return send
