| Pillar | Status in Code | What Actually Exists |
| :--- | :--- | :--- |
| **1. Hybrid RAG** | **Partially Implemented** (heuristic only; **buggy** in `inmemory`) | Dense vector search + post-retrieval bag-of-words overlap re-ranking (`60/40` in `RetrievalService`, `70/30` in `InMemoryVectorStoreService`), plus a dual-mode router (`TraditionalRAG` vs. `WorkerMCPPro` ReAct agent) and frontend 3-way Context Router (`RAG`/`ONLINE`/`DIRECT`). **No BM25, no sparse vectors, no RRF, and no cross-encoder reranker.** |
| **2. Qdrant / BGE** | **Implemented (Dense-Only)** | `QdrantVectorStoreService` with tunable HNSW params + `FastEmbedOfflineEmbeddings` (`BAAI/bge-small-en-v1.5` and `BAAI/bge-m3` via ONNX CPU) + `qdrant/qdrant:v1.9.0` in `docker-compose.yml`. Defaults still point to `inmemory` + `text-embedding-3-small`. |
| **3. Verifier Agent Consensus** | **Not Implemented (0%)** | **Does not exist anywhere in the repo** (no verifier agent, critic/judge LLM, voting, or multi-agent consensus). The closest related code is a single-pass answer formatter/PII stripper (`WorkerMCPPro._parse_output`) and anti-hallucination prompt rules. |

---

### 1. Hybrid RAG — What Was Built (and What Wasn't)

#### Actually Implemented
- **Post-Retrieval Lexical-Semantic Re-ranking (Heuristic, not BM25/RRF):**
  - `backend/app/services/retrievers/retrieval_service.py` (lines 58–70): In `RetrievalService.process_document_queries()`, after dense retrieval returns `docs_with_scores`, it computes simple token set overlap (`len(query_words ∩ doc_words) / max(len(query_words), 1)`) and blends it with the normalized dense score:
    $$\text{hybrid\_val} = 0.4 \cdot \text{overlap} + 0.6 \cdot \text{norm\_sim}$$
    It then formats the top chunks with inline citations (`[Citation N: source (Page X)]`). Note: this only runs in the **Traditional RAG** path, not in `/documents/query` or `retrieve_context`.
  - `backend/app/services/vector_stores/inmemory_vector_store.py` (lines 88–110, 303–324): Over-fetches `max(k * 2, 10)` dense candidates and re-ranks with `0.7 * score + 0.3 * overlap_ratio` (with `user_id` / `is_global` multi-tenant filtering).
- **Dual-Mode RAG Orchestration (Traditional vs. Agentic):**
  - `backend/app/services/agents/master_mcppro_agent.py` (`MasterMCPPro`) + `backend/app/prompts/master_agent_prompt.py`: Two-tier router that checks file extensions, runs a fast PyMuPDF pass (`process_document`), grabs a 500-char context preview via `retrieve_context`, and asks an LLM to pick `"traditional"` vs. `"agentic"`, with automatic fallback to `"agentic"` (re-ingesting via `PyMuPDF4LLM` / `llm_friendly=True`).
  - `backend/app/services/pipelines/traditional_rag.py` & `backend/app/tools/traditional_rag_tool.py`: Single-pass RAG with SHA-256 disk-cached vector stores (`VectorStoreCache`).
  - `backend/app/services/agents/worker_mcppro_agent.py` (`WorkerMCPPro`): Iterative ReAct tool-calling loop (up to `AGENT_MAX_ITERATIONS = 15`) scoped to `retrieve_context` and `url_request`, executing parallel tool calls via `asyncio.gather`.
  - `backend/app/tools/retrieve_context_tool.py`: Multi-query parallel dense search + LLM context summarization (`CONTEXT_SUMMARY_PROMPT`).
- **Document Ingestion, Cleaning & Chunking:**
  - `backend/app/services/preprocessors/document_processor.py`, `file_processor.py`, `utils/file_processor/document_splitter.py` (`MarkdownTextSplitter` / `RecursiveCharacterTextSplitter`, `1000` chars / `200` overlap), `chunk_cleaner.py` (script-aware cleaning + repetitive header/footer removal), and `custom_pptx_loader.py` (PyTesseract / EasyOCR).
- **Frontend Context Router & RAG Wiring:**
  - `frontend/lib/ai/context-router.ts` (`classifyQueryContext`) + `frontend/app/api/chat/route.ts`: Regex fast-path + LLM router classifying prompts into `RAG`, `ONLINE` (Tavily), or `DIRECT`, injecting `[CONTEXT ROUTER GUIDANCE]` to force `searchUploadedDocuments` (`frontend/voltagent/tools/customTools.ts` → `POST /documents/query`).
- **MCP RAG Exposure & Evaluation Script:**
  - `backend/mcp_server/server.py`, `tools/rag_mcp.py`, `tools/retrieve_context_mcp.py` expose `retrieve_context` and `rag_search` over FastMCP (`:8001/mcp`).
  - `backend/scripts/evaluate_rag.py`: Basic latency & average similarity score script against a 1-document sample dataset.

#### Missing / Broken in Hybrid RAG
- **Critical Bug in `InMemoryVectorStoreService`:** `inmemory_vector_store.py` uses `re.findall(...)` on lines 98, 103, 312, and 317, **but never imports `re`**. Because the search methods catch `Exception` and return `[]`, any non-empty hybrid search on the default `inmemory` vector store throws `NameError: name 're' is not defined` and silently returns `[]`.
- **No True Hybrid Sparse-Dense Retrieval or Reranking:** There is **no BM25**, **no sparse vectors (SPLADE / BGE-M3 lexical weights)**, **no Reciprocal Rank Fusion (RRF)**, and **no cross-encoder / neural reranker** anywhere in code or `requirements.txt`. Even `MCPPRO_AGENT_RESEARCH_SPEC.md` (Section 5.1, lines 223–224) explicitly acknowledges this gap after writing out the RRF formula in Section 3.3:
  > *"The system lacks hybrid sparse-dense reciprocal rank fusion (BM25 + BGE-M3/text-embedding-3) in its primary query loop."*  
  > *"The top-K chunks are directly forwarded from vector similarity search to LLM context assembly without a secondary neural reranker."*

---

### 2. Qdrant & BGE Embeddings — What Was Built

#### Actually Implemented
- **Offline BGE Embedder via FastEmbed (`backend/app/embedders/embedding_factory.py`):**
  - Built `FastEmbedOfflineEmbeddings` wrapping `fastembed.TextEmbedding` (CPU ONNX runtime, zero API keys) with sync and `asyncio.to_thread` async methods.
  - Supports `BAAI/bge-small-en-v1.5` (default BGE model and automatic fallback when OpenAI/Gemini keys are missing) and `BAAI/bge-m3` (selected if `"m3"` is in `EMBEDDING_MODEL`).
  - Built `EmbeddingFactory` with instance caching (`_instance_cache`) and 5-step provider cascade: Explicit FastEmbed/BGE → OpenAI (`text-embedding-3-small`) → Gemini (`gemini-embedding-001`) → default FastEmbed `BAAI/bge-small-en-v1.5` → `DeterministicEmbeddings` (1536-dim MD5 feature hasher).
  - Added `fastembed`, `qdrant-client`, and `langchain-qdrant` to `backend/requirements.txt`, and set `EMBEDDING_MODEL=BAAI/bge-small-en-v1.5` in root `.env.example`.
- **Qdrant Vector Store (`backend/app/services/vector_stores/qdrant_vector_store.py`, `vector_store_factory.py`, `config/settings.py`):**
  - Built `QdrantVectorStoreService(BaseVectorStore)` supporting remote/cloud URL (`prefer_grpc=True`), local on-disk (`QDRANT_PATH`), and `:memory:` modes.
  - Added HNSW tuning settings in `settings.py` (`QDRANT_HNSW_M=16`, `QDRANT_HNSW_EF_CONSTRUCT=100`, `QDRANT_HNSW_EF_SEARCH=64`, `QDRANT_HNSW_ON_DISK=False`) and wired them into `create_collection` (`Distance.COSINE`, `HnswConfigDiff`) and `similarity_search` / `similarity_search_with_score` (`SearchParams(hnsw_ef=..., exact=False)`).
  - Added dynamic vector dimension probing (`_get_embedding_dimension()`) so collection size auto-matches BGE (384 / 1024), OpenAI (1536), or Gemini (3072), recreating empty collections on dimension mismatch.
  - Added RFC-4122 UUID point-ID normalization (`_to_valid_qdrant_id`) and `get_document_summaries()` via `client.scroll(limit=1000)`.
  - Added a `qdrant/qdrant:v1.9.0` container service with healthcheck and persistent volume in root `docker-compose.yml`, plus a settings-default test (`test_qdrant_hnsw_defaults`) in `backend/tests/test_config_and_stores.py`.

#### Gaps / Issues in Qdrant & BGE
- **Dense-Only BGE-M3 & Qdrant:** Only `fastembed.TextEmbedding` (dense) is used; Qdrant sparse vectors / `RetrievalMode.HYBRID` are not configured.
- **Not Wired as Default:** `settings.py`, `.env.example`, and `backend/env.example` all default `DEFAULT_VECTOR_STORE=inmemory` (and `settings.py` / `backend/env.example` default `EMBEDDING_MODEL=text-embedding-3-small`). `docker-compose.yml` spins up `qdrant` but does not pass `DEFAULT_VECTOR_STORE=qdrant` or `QDRANT_URL=http://qdrant:6333` to `mcppro-backend`.
- **Broken Document Deletion in Qdrant:** `QdrantVectorStoreService` does not override `delete_by_document_id()` (which is also accidentally duplicated 3 times in `base_vector_store.py`, lines 43–53), so deleting a document via `DELETE /documents/{document_id}` tries to delete a single point ID equal to `document_id` instead of filtering by payload `metadata.document_id`.
- **No Functional Tests:** No test instantiates or queries `QdrantVectorStoreService` or `FastEmbedOfflineEmbeddings` (only the 4 HNSW integer defaults on `Settings` are asserted).

---

### 3. Verifier Agent Consensus — What Was Built

**Nothing was implemented for Verifier Agent Consensus.**
- Across the entire repository (code, prompts, tests, and both research papers), there are **zero** occurrences of `consensus`, `majority`, `vote`/`voting`, `critic`, `judge`, or any `VerifierAgent` class or workflow.
- The **only** match for the word `verifier` in the codebase is `StaticTokenVerifier` in `backend/mcp_server/server.py` (lines 11–26), which is FastMCP bearer-token auth.
- **Closest adjacent mechanisms that do exist:**
  1. **Single-Pass Output Formatting / PII Cleaner:** `WorkerMCPPro._parse_output()` (`backend/app/services/agents/worker_mcppro_agent.py`, lines 43–54) invokes `OUTPUT_PARSER_PROMPT` (`backend/app/prompts/output_parser_prompt.py`) to strip markdown, cap output at ≤2 sentences, and redact unrequested PII. It does **not** cross-check claims against retrieved chunks or compare multiple agent outputs.
  2. **Prompt-Level Grounding Rules:** `traditional_rag_prompt.py`, `worker_agent_prompt.py`, `context_summary_prompt.py`, and `general-agent.ts` instruct the single LLM to stay faithful to context, avoid hallucinations, and include inline citations.
  3. **Unused Safety Refinement Prompt:** `frontend/app/chat/lib/ai/prompts/query-refinement-prompt.ts` defines a prompt-injection sanitizer, though it is not imported anywhere in the active routes.

### 1. Multi-Format Document Ingestion, OCR & Multilingual Chunk Cleaning
- **Batched Ingestion & Multi-Tenant Metadata** (`backend/app/services/preprocessors/document_processor.py`):
  - Shared `_index_local_file()` pipeline supporting both remote URLs (`process_document_url`) and direct uploads (`process_document_file`), writing chunks in batches (`batch_size=2000`) with metadata (`document_id`, `user_id`, `is_global`, `page`, `source`, `chunk_index`, `total_chunks`).
- **Format Sniffing & Dual PDF Loaders** (`backend/app/services/preprocessors/file_processor.py`):
  - SSRF-guarded URL validation + binary magic-byte detection (`%PDF`, ZIP-based Office docs `PK\x03\x04`, JPEG, PNG).
  - Dual PDF extraction strategy: fast `PyMuPDFLoader` for single-pass queries vs. layout-preserving Markdown `PyMuPDF4LLMLoader(mode='single')` for complex/tabular agentic queries.
  - Supports PDF, DOCX/DOC (`DocxLoader`), XLSX/XLS (`XlsxLoader`), PPTX/PPT (`CustomPptxLoader`), TXT/MD (`TextLoader`), and standalone image OCR via `pytesseract`.
- **Slide Image OCR Loader** (`backend/app/services/utils/file_processor/custom_pptx_loader.py`):
  - Walks `python-pptx` picture shapes, decodes embedded images via OpenCV (`cv2.imdecode`), extracts text with `EasyOCR` or `PyTesseract` (`--psm 6`), and merges OCR output with standard slide text (`standard_combined`).
- **Chunk Splitting & Script-Aware Cleaning** (`backend/app/services/utils/file_processor/document_splitter.py`, `chunk_cleaner.py`):
  - Configurable `MarkdownTextSplitter` / `RecursiveCharacterTextSplitter` (`chunk_size=1000`, `chunk_overlap=200`).
  - Unicode script detector (`_detect_script_type`) supporting **Latin, Indic (9 scripts including Devanagari, Malayalam, Tamil, Kannada, Telugu, etc.), Arabic, and CJK**, adjusting minimum line/chunk length thresholds per script.
  - Cross-page header/footer noise detector (`detect_repetitive_patterns`) that strips lines recurring across >30% of PDF pages (page numbers, company suffixes, policy IDs).

---

### 2. Multi-Backend Vector Stores, Caching & 5-Tier Embedding Cascade
- **3 Additional Vector Stores** (`backend/app/services/vector_stores/`):
  - **Pinecone** (`pinecone_vector_store.py`): Serverless AWS index creation, string metadata coercion, namespace scoping, `delete_by_document_id`, and exponential-backoff polling to verify indexing/deletion propagation.
  - **Supabase `pgvector`** (`supabase_vector_store.py` + `backend/schemas/supabase_vector_setup.sql`): `VECTOR(1536)` table, IVFFlat cosine index, GIN JSONB metadata index, and PostgreSQL RPC functions (`match_documents`, `get_document_count`, `delete_documents`).
  - **In-Memory Store + Disk Cache** (`inmemory_vector_store.py`, `vector_store_cache.py`): SHA-256 disk caching keyed by `{document_url}::{std|llm}`, concurrency-safe merge-on-load (`load_from_cache` merges chunks instead of overwriting concurrent requests' data), and document-isolated `save_to_cache`.
- **Provider-Aware Embedding Cascade** (`backend/app/embedders/embedding_factory.py`):
  - Cached factory cascading across: explicit BGE/FastEmbed → OpenAI (`text-embedding-3-small`) → Google Gemini (`gemini-embedding-001`) → default offline BGE → `DeterministicEmbeddings` (a zero-dependency 1536-dim MD5 feature-hashing fallback).

---

### 3. Two-Tier Agentic Orchestration, ReAct Loop & Prompt Engineering
- **Master/Worker Agent Pipeline** (`backend/app/services/agents/master_mcppro_agent.py`, `worker_mcppro_agent.py`):
  - `MasterMCPPro`: Routes documents between single-pass `traditional_rag` and iterative `WorkerMCPPro`, purging first-pass standard PDF vector IDs before re-ingesting with `PyMuPDF4LLM` when switching to agentic mode, with automatic fallback from traditional to agentic on failure.
  - `WorkerMCPPro`: Multi-turn ReAct tool loop (`AGENT_MAX_ITERATIONS=15`, `AGENT_TEMPERATURE=0.1`), parallel per-turn tool execution via `asyncio.gather`, server-side `document_id` scoping so the LLM cannot query outside the target document, defensive JSON argument parsing (`_safe_json_loads`), and post-processing via `_parse_output`.
- **Specialized Prompt Suite**:
  - `backend/app/prompts/master_agent_prompt.py`: Single-token mode classifier (`traditional` vs. `agentic`).
  - `backend/app/prompts/worker_agent_prompt.py`: Separate workflows for information vs. multi-step instruction queries, raw token/code extraction, and Malayalam/English script preservation.
  - `backend/app/prompts/traditional_rag_prompt.py`: Prompt-injection defense warning, factual-discrepancy dual-answering (report document value + mathematically/factually correct value), domain guardrails, and PII policies.
  - `backend/app/prompts/context_summary_prompt.py`: Strict point-wise chunk summarizer invoked inside `retrieve_context`.
  - `backend/app/prompts/output_parser_prompt.py`: Strips markdown/meta-words, enforces ≤2 sentences, and applies conditional PII redaction.
  - `frontend/app/chat/lib/ai/prompts/`: General chat prompt (`general-agent.ts` with mandatory tool-call & inline citation rules), unified challenge/web/GitHub/RAG agent prompt (`base-prompt.ts`), and an unused prompt-injection sanitizer (`query-refinement-prompt.ts`).

---

### 4. Frontend 3-Way Context-Aware Query Router
- **Intent Classifier & Query Refiner** (`frontend/lib/ai/context-router.ts`):
  - Routes chat prompts across **`RAG`** (knowledge base), **`ONLINE`** (Tavily live search), and **`DIRECT`** (direct LLM).
  - Combines **0ms regex fast-paths** (greetings/coding → `DIRECT`, explicit file/KB references → `RAG`, live weather/news/stock queries → `ONLINE`) with a configurable low-cost LLM fallback (`temperature=0.0`, `maxTokens=150`, 10s timeout, JSON + regex fallback) conditioned on the last 2 messages and admin-defined `system_knowledge_description`.
- **Chat Integration & Admin Testing UI** (`frontend/app/api/chat/route.ts`, `frontend/app/api/admin/router-test/route.ts`, `frontend/app/(default)/admin/components/context-router-tab.tsx`):
  - Streams `router_decision` annotations to the UI, appends `[CONTEXT ROUTER GUIDANCE]` to steer tool invocation, logs route/confidence/reasoning/token counts to Supabase, and provides a live router test bench in `/admin`.

---

### 5. Multi-Provider LLM Abstraction & Cross-Provider Tool-Calling Normalization
- **Backend 7-Provider Layer** (`backend/app/providers/`):
  - `LLMProviderFactory` supporting **OpenAI, Google Gemini, Anthropic Claude, Groq, Cerebras, OpenRouter, and local LM Studio**, plus automatic startup failover (`openai` → `gemini` → `groq`) in `_get_services()` and `WorkerMCPPro`.
  - **Cross-Provider Tool-Calling Adapter** (`backend/app/providers/tool_calling.py` + unit tests in `backend/tests/test_tool_calling.py`): Translates OpenAI-format message/tool schemas to/from LangChain `bind_tools` / `AIMessage` (`to_langchain_messages`, `openai_tool_schema`, `wrap_ai_message`, `content_to_text`), letting Gemini, Anthropic, and Groq run the same tool-calling loop as OpenAI. *(Minor bug: `cerebras_provider.py` line 49 calls `openai_tool_schema` without importing it.)*
- **Frontend Model Catalog & Live Discovery** (`frontend/lib/ai/models.ts`, `frontend/app/chat/lib/ai/providers/providers.ts`, `frontend/app/api/models/route.ts`):
  - Curated catalog across 6 providers (OpenAI, Google, Anthropic, Groq, xAI, OpenRouter) with capability flags (`tools`, `vision`, `reasoning`, `streaming`) and token pricing, merged with live provider model discovery (5-minute cache) and per-user/system API key resolution.

---

### 6. Agent Tools, FastMCP Server & Retrieval APIs
- **Backend Tool Registry** (`backend/app/tools/`): Lazy-initialized `ToolRegistry` wrapping `process_document`, `retrieve_context` (parallel multi-query vector search + LLM summarization), `traditional_rag`, and `url_request` (pooled `aiohttp` client with SSRF protection `is_safe_url`, redirect re-checks, and 5MB cap).
- **FastMCP RAG Server** (`backend/mcp_server/` & mounted at `/mcp` in `backend/app/main.py`): Exposes `retrieve_context` and `rag_search` over Streamable HTTP with optional bearer auth (`StaticTokenVerifier`).
- **Retrieval & Streaming Endpoints** (`backend/app/api/v1/endpoints/documents.py`, `mcppro_agent.py`): `/documents/upload` (25MB cap, SHA-256 UUID5 deduplication), `/documents/query` (multi-tenant filtered search), `/documents` (list/delete), `/mcppro-agent/run`, and `/mcppro-agent/run/stream` (SSE).
- **Frontend AI Tools & MCP Client Manager** (`frontend/voltagent/tools/customTools.ts`, `frontend/app/chat/lib/ai/mcp-servers/mcp-client-manager.ts`):
  - `searchUploadedDocumentsTool` (queries `/documents/query` with `user_id` isolation and formats `[Citation [N]]` blocks), `tavilySearchTool`, `generateChartTool`, `generateImageTool` (Gemini image generation → Supabase storage), and `stagehandRunTool` / `playwrightCloudBrowserTool` (Browserbase CDP + Fetch API + direct HTML fallback).
  - Multi-server `MCPClientManager` supporting `stdio` and Streamable HTTP transports, timeouts, reconnects, and 60s tool-schema caching.

---

### 7. RAG Telemetry, Evaluation, Tests & Research Artifacts
- **Automated RAG Evaluation Script** (`backend/scripts/evaluate_rag.py`): Measures indexing latency, query latency, chunk counts, average similarity scores, and pipeline success rate.
- **Request Telemetry** (`backend/app/services/logging/supabase_logger.py` + `backend/schemas/database_setup.sql`): Async background logging of RAG/agent requests, answers, timings, vector store metadata, and tool traces to Supabase `mcppro_requests`.
- **Offline Tests & E2E RAG Check**: Unit tests for provider tool calling (`test_tool_calling.py`), store metadata/summaries (`test_config_and_stores.py`), endpoint contracts (`test_run_endpoint.py`), auth/upload security (`test_security.py`), and an MCP RAG E2E script (`frontend/tests/e2e/verify-mcp-rag.mjs`).
- **Research Specification & Paper** (`MCPPRO_AGENT_RESEARCH_SPEC.md`, `RESEARCH_PAPER_FINAL.md`): System spec, architectural gap audit, and a cost-utility paper formulating token decomposition and the Pareto Flip Frontier for single-pass vs. tool-calling agentic RAG *(note: the benchmark scripts/JSON datasets referenced in these docs are not included in the zip)*.