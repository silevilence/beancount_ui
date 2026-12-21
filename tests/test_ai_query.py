import json

import httpx
import pytest
from beancount_ui.app import create_app
from fastapi.testclient import TestClient

CONFIG = {"provider": "DeepSeek", "base_url": "https://api.deepseek.com", "model": "deepseek-flash"}
URL = "/api/ai/config"


def test_manual_configuration_only(ledger, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "environment-only")
    client = TestClient(create_app(ledger.settings))
    assert not client.get(URL).json()["key_configured"]
    assert client.post(URL, json=CONFIG).status_code == 422
    result = client.post(URL, json=CONFIG | {"api_key": "manual-only"})
    assert result.json()["key_configured"] and "manual-only" not in result.text
    assert client.post(URL, json=CONFIG | {"model": "changed"}).json()["key_configured"]
    assert client.post(URL, json=CONFIG | {"base_url": "https://other.example"}).status_code == 422
    assert "manual-only" not in client.post(URL, json={"api_key": "manual-only"}).text
    assert not client.post(URL, json=CONFIG | {"clear_key": True}).json()["configured"]


def test_generation_uses_only_schema_and_executes_locally(ledger, monkeypatch):
    client = TestClient(create_app(ledger.settings))
    client.post(URL, json=CONFIG | {"api_key": "manual-only"})

    def respond(request):
        assert request.headers["authorization"] == "Bearer manual-only"
        prompt = json.loads(request.content)["messages"]
        assert "Expenses:Food" in str(prompt)
        for private in ("街角食堂", "工作日套餐", "25.50", "Assets:Bank", "Income:Salary"):
            assert private not in str(prompt)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "query": "SELECT currency, sum(number) AS total "
                                    "WHERE account = 'Expenses:Food' GROUP BY currency"
                                }
                            )
                        }
                    }
                ]
            },
        )

    monkeypatch.setattr("beancount_ui.ai_query.transport", httpx.MockTransport(respond))
    response = client.post("/api/ai/generate", json={"question": "今年餐饮支出是多少"})
    assert client.post("/api/query", json={"query": response.json()["query"]}).json()["rows"] == [
        ["CNY", "25.50"]
    ]


@pytest.mark.parametrize("mode", ["timeout", "auth", "bad", "write", "clarify"])
def test_generation_failures(ledger, monkeypatch, mode):
    client = TestClient(create_app(ledger.settings))
    client.post(URL, json=CONFIG | {"api_key": "manual-only"})

    def respond(request):
        if mode == "timeout":
            raise httpx.ReadTimeout("manual-only")
        if mode == "auth":
            return httpx.Response(401, text="manual-only")
        text = {
            "bad": "invalid",
            "write": '{"query":"INSERT INTO #postings VALUES (1)"}',
            "clarify": '{"clarification":"请补充日期"}',
        }[mode]
        return httpx.Response(200, json={"choices": [{"message": {"content": text}}]})

    monkeypatch.setattr("beancount_ui.ai_query.transport", httpx.MockTransport(respond))
    response = client.post("/api/ai/generate", json={"question": "查账"})
    assert "manual-only" not in response.text
    if mode == "clarify":
        assert response.json()["clarification"] == "请补充日期"
    else:
        assert response.status_code == 422
