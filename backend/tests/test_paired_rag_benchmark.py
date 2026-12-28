import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from types import SimpleNamespace

from langchain_core.messages import AIMessage
import pytest

from scripts.benchmark_paired_rag import (
    CASES, MAX_CALLS_PER_ROUTE, LMStudioProvider, OpenRouterProvider, RecordingProvider, run, usage_counts,
)


def test_paired_usage_keeps_missing_values_and_distinguishes_provider_shapes():
    assert usage_counts(AIMessage(content="", usage_metadata={
        "input_tokens": 10, "output_tokens": 0, "total_tokens": 10,
    })) == (10, 0)
    assert usage_counts(SimpleNamespace(usage=SimpleNamespace(prompt_tokens=100, completion_tokens=3))) == (100, 3)
    assert usage_counts(None) == (None, None)


def test_local_provider_applies_the_same_request_configuration():
    provider = LMStudioProvider(model="fixture", temperature=0, timeout=30, max_retries=0)
    assert provider.llm.temperature == 0
    assert provider.llm.request_timeout == provider.client.timeout == 30
    assert provider.llm.max_retries == provider.client.max_retries == 0


def test_live_provider_has_bounded_requests_and_recorder_rejects_extra_calls():
    provider = OpenRouterProvider(api_key="fixture", model="fixture", temperature=0,
                                  timeout=15, max_retries=0, max_tokens=256)
    assert provider.llm.temperature == 0
    assert provider.llm.request_timeout == provider.client.timeout == 15
    assert provider.llm.max_retries == provider.client.max_retries == 0
    assert provider.llm.max_tokens == provider.max_tokens == 256
    recorder = RecordingProvider(provider)
    for _ in range(MAX_CALLS_PER_ROUTE):
        recorder.start_call()
    with pytest.raises(RuntimeError, match="model call limit"):
        recorder.start_call()


async def test_scripted_paired_run_accounts_for_every_stage():
    first, linked, last = await run(None)
    assert [row["order"][0] for row in (first, linked, last)] == ["single_pass", "agentic", "single_pass"]
    for row, lookups in ((first, 1), (linked, 2), (last, 1)):
        baseline, agent = (row["routes"][route] for route in ("single_pass", "agentic"))
        assert baseline["exact_match"] and agent["exact_match"]
        assert [call["stage"] for call in baseline["model_calls"]] == ["single_pass_answer"]
        assert [call["stage"] for call in agent["model_calls"]] == (
            ["agent_turn", "retrieval_summary"] * lookups + ["agent_turn", "answer_formatting"]
        )
        assert all(call["input_tokens"] is None and call["output_tokens"] is None
                   for call in baseline["model_calls"] + agent["model_calls"])


async def test_loopback_provider_records_native_and_langchain_usage(monkeypatch):
    from scripts import benchmark_paired_rag as benchmark

    class LocalCompletion(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path != "/v1/chat/completions":
                self.send_error(404)
                return
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            tool_turn = bool(request.get("tools")) and request["messages"][-1]["role"] == "user"
            message = {"role": "assistant", "content": "COP-401"}
            if tool_turn:
                message.update(content=None, tool_calls=[{"id": "lookup", "type": "function", "function": {
                    "name": "retrieve_context", "arguments": '{"questions":["copper checklist code"]}',
                }}])
            payload = json.dumps({
                "id": "completion", "object": "chat.completion", "created": 0, "model": request["model"],
                "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if tool_turn else "stop"}],
                "usage": {"prompt_tokens": 42, "completion_tokens": 3, "total_tokens": 45},
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_):
            pass

    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    monkeypatch.setattr(benchmark, "CASES", CASES[:1])
    with ThreadingHTTPServer(("127.0.0.1", 0), LocalCompletion) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            provider = LMStudioProvider(model="fixture", base_url=f"http://127.0.0.1:{server.server_port}/v1",
                                        temperature=0, timeout=3, max_retries=0)
            reports = await run(provider)
        finally:
            server.shutdown()
            thread.join()

    routes = reports[0]["routes"]
    assert [len(routes[route]["model_calls"]) for route in ("single_pass", "agentic")] == [1, 4]
    for route in routes.values():
        assert route["error"] is None and route["exact_match"]
        assert [(call["input_tokens"], call["output_tokens"]) for call in route["model_calls"]] == (
            [(42, 3)] * len(route["model_calls"])
        )
