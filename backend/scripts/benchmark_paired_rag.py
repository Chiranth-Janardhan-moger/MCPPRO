"""Run paired single-pass and retrieval-only agentic QA on a synthetic corpus."""

import argparse
import asyncio
from contextlib import redirect_stdout
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
from threading import Lock
from time import perf_counter
from unittest.mock import patch

from langchain_core.messages import AIMessage

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from app.embedders.embedding_factory import DeterministicEmbeddings
from app.providers.lmstudio_provider import LMStudioProvider
from app.providers.openrouter_provider import OpenRouterProvider
from app.providers.tool_calling import wrap_ai_message
from app.services.agents.worker_mcppro_agent import WorkerMCPPro
from app.services.retrievers.retrieval_service import RetrievalService
from app.services.vector_stores.inmemory_vector_store import InMemoryVectorStoreService
from app.tools.registry import ToolRegistry
from app.tools.retrieve_context_tool import RetrieveContextTool


CORPUS = {
    "operations": ["Copper runbook: the copper checklist code is COP-401.",
                   "The amber handover team is Delta.", "The Delta paging code is DEL-572."],
    "warehouse": ["The north dock seal is NDS-204.", "The south dock seal is SDS-305."],
}
CASES = [
    ("lookup-code", "operations", "What is the copper checklist code? Return only the code.", ["copper checklist code"], "COP-401"),
    ("linked-code", "operations", "What is the paging code of the amber handover team? Return only the code.",
     ["amber handover team", "Delta paging code"], "DEL-572"),
    ("lookup-seal", "warehouse", "What is the north dock seal? Return only the code.", ["north dock seal"], "NDS-204"),
]
MAX_CALLS_PER_ROUTE = 10


class ScriptedModel:
    """Exercise control flow offline; emits no usage and cannot estimate quality."""

    def __init__(self, lookups, answer):
        self.lookups = lookups
        self.answer = answer

    def get_langchain_llm(self):
        return self

    def invoke(self, prompt):
        return AIMessage(content=self.answer if self.answer in str(prompt) else "")

    async def ainvoke(self, prompt):
        return self.invoke(prompt)

    async def chat_completion_with_tools(self, messages, tools, temperature):
        observations = [message["content"] for message in messages if message["role"] == "tool"]
        if len(observations) < len(self.lookups):
            index = len(observations)
            return wrap_ai_message(AIMessage(content="", tool_calls=[{
                "name": "retrieve_context", "id": f"lookup_{index}",
                "args": {"questions": [self.lookups[index]]},
            }]))
        return wrap_ai_message(self.invoke(observations))


def usage_counts(response):
    usage = getattr(response, "usage_metadata", None)
    if usage is not None:
        return usage.get("input_tokens"), usage.get("output_tokens")
    usage = getattr(response, "usage", None)
    return (usage.prompt_tokens, usage.completion_tokens) if usage is not None else (None, None)


class RecordingProvider:
    def __init__(self, provider):
        self.provider = provider
        self.calls = []
        self.started_calls = 0
        self.lock = Lock()

    def start_call(self):
        with self.lock:
            if self.started_calls >= MAX_CALLS_PER_ROUTE:
                raise RuntimeError("Pilot model call limit reached")
            self.started_calls += 1
        return perf_counter()

    def get_langchain_llm(self):
        return self

    def record(self, stage, started, response):
        input_tokens, output_tokens = usage_counts(response)
        self.calls.append({"stage": stage, "milliseconds": round((perf_counter() - started) * 1000, 3),
                           "input_tokens": input_tokens, "output_tokens": output_tokens,
                           "failed": response is None})

    def invoke(self, prompt):
        response, started = None, self.start_call()
        try:
            response = self.provider.get_langchain_llm().invoke(prompt)
            return response
        finally:
            self.record("answer_formatting", started, response)

    async def ainvoke(self, prompt):
        stage = "retrieval_summary" if isinstance(prompt, str) else "single_pass_answer"
        response, started = None, self.start_call()
        try:
            response = await self.provider.get_langchain_llm().ainvoke(prompt)
            return response
        finally:
            self.record(stage, started, response)

    async def chat_completion_with_tools(self, messages, tools, temperature):
        response, started = None, self.start_call()
        try:
            response = await self.provider.chat_completion_with_tools(messages, tools, temperature=0)
            return response
        finally:
            self.record("agent_turn", started, response)


async def run_route(route, store, case, local_provider):
    _, document_id, question, lookups, expected = case
    provider = RecordingProvider(local_provider if local_provider is not None else ScriptedModel(lookups, expected))
    answer, error, tool_calls = None, None, []
    started = perf_counter()
    try:
        if route == "single_pass":
            result = await RetrievalService(store, provider).process_document_queries(document_id, [question], k=2)
            answer = result["answers"][0]
            if result["debug_info"][0].get("error"):
                error = "Single-pass pipeline failed"
        else:
            registry = ToolRegistry([RetrieveContextTool(vector_store=store, llm_provider=provider)])
            worker = WorkerMCPPro(provider, registry=registry)
            worker.max_iterations = 5
            answer, tool_calls = await worker.answer_question(question, k=2, document_id=document_id)
            if answer in ("Max iterations reached", "No answer"):
                error = answer
    except Exception as exc:
        error = type(exc).__name__
    return {"answer": answer if not error else None, "error": error,
            "exact_match": not error and bool(answer) and answer.strip().casefold() == expected.casefold(),
            "milliseconds": round((perf_counter() - started) * 1000, 3), "model_calls": provider.calls,
            "tools": [{"name": call["tool"], "success": call["result"]["success"]} for call in tool_calls]}


async def run(local_provider):
    with patch("app.services.vector_stores.inmemory_vector_store.EmbeddingFactory.create_embedding_model",
               return_value=DeterministicEmbeddings(dim=256)):
        store = InMemoryVectorStoreService()
    for document_id, chunks in CORPUS.items():
        store.add_documents(chunks, [{"document_id": document_id}] * len(chunks))
    results = []
    for index, case in enumerate(CASES):
        routes = ("single_pass", "agentic") if index % 2 == 0 else ("agentic", "single_pass")
        results.append({"case": case[0], "question": case[2], "expected": case[4], "order": routes,
                        "routes": {route: await run_route(route, store, case, local_provider) for route in routes}})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    model_options = parser.add_mutually_exclusive_group()
    model_options.add_argument("--local-model", help="Model ID already running in LM Studio at 127.0.0.1:1234")
    model_options.add_argument("--openrouter-model", help="OpenRouter model ID; sends only the synthetic fixture to OpenRouter")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    local_provider = None
    mode = "scripted_control_flow_only"
    if args.local_model:
        mode = "local_model"
        local_provider = LMStudioProvider(model=args.local_model, base_url="http://127.0.0.1:1234/v1",
                                          temperature=0, timeout=30, max_retries=0)
    if args.openrouter_model:
        from app.config.settings import settings

        key = settings.OPENROUTER_API_KEY
        if not key:
            parser.error("Configure OPENROUTER_API_KEY before the live pilot")
        mode = "openrouter_model"
        local_provider = OpenRouterProvider(api_key=key, model=args.openrouter_model, temperature=0,
                                            timeout=15, max_retries=0, max_tokens=256)
    with open(os.devnull, 'w', encoding='utf-8') as quiet:
        with redirect_stdout(quiet if args.openrouter_model else sys.stderr):
            results = asyncio.run(run(local_provider))
    sources = [Path(__file__), *(BACKEND / path for path in (
        "app/services/agents/worker_mcppro_agent.py", "app/services/retrievers/retrieval_service.py",
        "app/tools/retrieve_context_tool.py", "app/tools/registry.py",
        "app/providers/lmstudio_provider.py", "app/providers/openrouter_provider.py", "app/providers/tool_calling.py",
        "app/prompts/worker_agent_prompt.py", "app/prompts/traditional_rag_prompt.py",
        "app/prompts/context_summary_prompt.py", "app/prompts/output_parser_prompt.py",
        "app/services/vector_stores/inmemory_vector_store.py", "app/embedders/embedding_factory.py",
    ))]
    payload = json.dumps({"mode": mode,
                          "model": args.local_model or args.openrouter_model, "measured_at_utc": datetime.now(timezone.utc).isoformat(),
                          "source_sha256": {p.relative_to(BACKEND).as_posix(): sha256(p.read_bytes()).hexdigest() for p in sources},
                          "k": 2, "max_agent_iterations": 5, "max_calls_per_route": MAX_CALLS_PER_ROUTE,
                          "max_output_tokens_per_call": 256 if args.openrouter_model else None, "results": results}, indent=2) + "\n"
    if args.output:
        args.output.write_text(payload, encoding="utf-8")
    else:
        print(payload, end="")


if __name__ == "__main__":
    main()
