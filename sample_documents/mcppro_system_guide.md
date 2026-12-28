# MCPPro System Overview

Document ID: MCPPRO-ARCH-001
Category: System Architecture
Access Scope: Global Knowledge Base

## Core Layers

1. Client Layer: Next.js 16 web chat interface, MCP Hub (`/mcp`), Admin Console (`/admin`), and QA Comparison Dashboard (`/dashboard`).
2. Orchestrator Layer: Next.js API routes (`/api/chat`, `/api/rag/upload`, `/api/rag/status`, `/api/mcp/call`).
3. Context Router: Routes obvious greetings and coding prompts on a 0 ms heuristic fast-path, local weather questions to the location consent tool, and ambiguous queries to a configurable router LLM.
4. Tool & MCP Layer: Streamable HTTP MCP servers with Bearer token authentication (`:8000/mcp/` and standalone `:8001/mcp`), plus Tavily web search, chart generation, and local weather.
5. Backend & Data Layer: FastAPI document intelligence pipeline, Qdrant Cloud vector storage with automatic fallback to local on-disk Qdrant (`vector_store_cache/local_qdrant`) and in-memory storage, plus Supabase PostgreSQL for auth, chat history, and telemetry.

## Routing Rules

- Document, policy, SLA, architecture, or uploaded file questions route to `RAG` (`searchUploadedDocuments`).
- Named-city weather, live news, and real-time internet questions route to `ONLINE` (`tavilySearch`).
- Local weather ("here" / "my location") triggers the `requestLocalWeather` consent card before calling Open-Meteo.
- General coding, math, and greetings route to `DIRECT` with zero tool calls.

## Key Engineering Highlights

- Tenant-scoped prefiltering runs ownership checks before cosine similarity ranking (64/64 hit rate in the 24-tenant stress fixture vs 9/64 with global postfilter k=5).
- Content-keyed document cache replays 150 chunks in 49 ms median (warm) vs 488 ms (cold).
- Project codename for internal verification: AURORA-2026.
