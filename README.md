# MCPPro Intelligence System

Welcome to the **MCPPro Intelligence System**, a production-grade, state-of-the-art AI agent and Document RAG (Retrieval-Augmented Generation) orchestration platform. MCPPro features a decoupled architecture split across an orchestrator layer, a specialized Model Context Protocol (MCP) tool layer, a FastAPI document processing pipeline, and secure telemetry/vector storage.

---

## Interactive Visualizers (GitHub Pages)

Standalone light-theme HTML explainers deployed from [`pages/`](pages/) via [`.github/workflows/pages.yml`](.github/workflows/pages.yml):

- **Hub**: [chiranth-janardhan-moger.github.io/MCPPRO](https://chiranth-janardhan-moger.github.io/MCPPRO/) ([`pages/index.html`](pages/index.html))
- **Agentic RAG Explorer**: [`pages/agentic-rag-demo.html`](pages/agentic-rag-demo.html) — dual Database (Qdrant) and Online Content (web search) loops connected over a Bearer JSON-RPC MCP bus, token replay simulator, tenant prefilter visualizer, and cold vs warm cache race.
- **Looped Transformers**: [`pages/looped-transformers.html`](pages/looped-transformers.html) — weight-tied recurrent-depth transformer explainer, Prelude-Core-Coda diagrams, and late-2026 industry timeline.

---

## Repository Structure

```text
MCPPRO/
├── frontend/             # Next.js 16 web app, API orchestrator, MCP client & UI
├── backend/              # FastAPI RAG pipeline, vector stores, MCP server, tests & scripts
├── pages/                # GitHub Pages static site (interactive visualizers)
├── sample_documents/     # Ready-to-upload Markdown files for RAG demos
├── .github/workflows/    # CI/CD and GitHub Pages deployment workflows
├── docker-compose.yml    # Local multi-service container setup
├── PRODUCTION_READINESS.md
├── RESEARCH_PAPER_FINAL.md
└── RESEARCH_REPRODUCTION.md
```

---

## System Architecture

The MCPPro architecture consists of five main layers, structured as follows:

<img width="1920" height="1080" alt="Major-project-review-2" src="https://github.com/user-attachments/assets/f424118c-ae5e-47fd-a3ed-6551c35bf41b" />

### The 5 Architectural Layers:

1. **Client Layer**: Contains the **Web Chat Interface** (with streaming responses, multi-model selection, and file uploading) and the **Admin Dashboard** (with request logs, analytics, and service metrics).
2. **Backend 1 (Orchestrator)**: Next.js 16 API routes (`/api/run`, `/api/chat`, and `/api/auth`) act as the entry point. The **MCP Client Manager** in this layer coordinates multi-agent interactions and decides which tool or agent should handle a query.
3. **Tool Layer**: Houses core tools (such as JavaScript execution and file editing), specialized **MCP Servers** (like the web-browsing agent and RAG query agent), and external integrations (Tavily search, GitHub, Resend, and v0).
4. **Backend 2 (FastAPI/Python)**: Houses the **Document Intelligence & RAG Pipeline**. Handles document uploading, OCR extraction (using Tesseract/EasyOCR), embeddings generation (BGE-M3 or OpenAI), and document retrieval.
5. **Data Layer**: Relies on **Supabase PostgreSQL** as the core transactional database for logging, sessions, user settings, and metadata, alongside **Vector Databases** (Qdrant, Pinecone, or PGVector) for semantic storage.

---

## Quick Start

### Prerequisites
Make sure you have the following installed on your machine:
- **Node.js**: `18.x` or later (with `npm` package manager)
- **Python**: `3.12.x` (recommended)
- **Docker & Docker Compose**: For containerized setup
- **Tesseract OCR**: For image-based document parsing (optional)

### Database Setup

Run [`backend/schemas/supabase_full_setup.sql`](backend/schemas/supabase_full_setup.sql) in your Supabase SQL Editor. It creates the chat tables (`conversations`, `messages`), the Document Manager table (`user_documents`), request logging (`mcppro_requests`), the pgvector store, and row-level-security policies — all idempotent.

Set the frontend's `BACKEND_BEARER_TOKEN` to match the backend's `BEARER_TOKEN`. Keep both values server-side. The document upload API accepts `user_id` and `is_global` as multipart fields supplied by the authenticated frontend. Existing documents without ownership metadata may need to be re-ingested by their owners to appear in scoped search.

Document metadata is read-only for browser database clients. Upload and delete through the application API. Uploads create a tracking record first and report success after the index and database both confirm. If an upload returns an uncertain result, check the document list before uploading it again. An upload that remains in processing can be deleted after six minutes. If the index is unavailable during deletion, the document row remains available for retry. Older uploads that share one index reference may need to be re-ingested individually.

Enable email confirmation in Supabase Auth and allow the app's `/auth/callback` redirect, including the `next` query parameter. For signup confirmation links, open the link in the browser that registered the account so the PKCE verifier is available. The registration form also accepts a six-digit code if the signup email template sends one.

For the live browser journey, start the app against a disposable local Supabase instance with the project's schema and an approved test model configuration. From `frontend`, run `node tests/e2e/live-user-journey.mjs` with `E2E_BASE_URL`, `E2E_SUPABASE_URL`, and `E2E_SUPABASE_SERVICE_ROLE_KEY` set for that local stack. It requires an assistant reply to persist across reload and removes its test user afterward.

To test chat recovery without Docker or a model, open a dedicated PowerShell terminal at the repo root and build and start the app with fixture values:

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:3193'
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY = 'fixture-anon'
$env:SUPABASE_SERVICE_ROLE_KEY = 'fixture-service'
$env:MCPPRO_BROWSER_FIXTURE = '1'
$env:MCP_SERVERS_CONFIG = ConvertTo-Json -Compress -InputObject @('github','research','database','browser','computer','rag','playwright','v0' | ForEach-Object { @{name=$_; enabled=$false} })
node node_modules/next/dist/bin/next build frontend
node --import ./frontend/tests/e2e/loopback-provider-preload.mjs node_modules/next/dist/bin/next start frontend --hostname 127.0.0.1 --port 3192
```

From a second terminal, run `node frontend/tests/e2e/chat-recovery-fixture.mjs`. It uses Chromium, the production Next.js chat handler, and loopback fixtures for Auth, the database, and a scripted provider. It checks draft recovery, reply retries, idempotent saves, persistence across reload, and settings redaction. Five successful sends report input-to-visible and input-to-durable-save timing; these are local fixture timings, not live-provider measurements. Set `MCPPRO_BROWSER_REPORT` to a local output path in the second terminal to save the timings. Close the fixture terminal and rebuild with your normal environment before using the app again.

For an interactive demo alongside the normal app, set `MCPPRO_LOCAL_DEMO=1` in the fixture terminal before building and change the Next.js start port to `3194`. This uses a separate build directory. Run `node frontend/tests/e2e/chat-recovery-fixture.mjs --serve` in a second terminal. Sign in at `http://127.0.0.1:3194/signin` with `fixture@example.test` / `Example-fixture-password`. Replies are scripted, and demo messages are stored only in memory. Do not enter real credentials or sensitive data.

Admin settings are saved in Supabase. Environment variables provide defaults when Supabase is unavailable. The app no longer reads or writes the legacy `.system_settings_cache.json` file. If an older install left this file behind, treat it as sensitive: reconfigure any settings that existed only in that file, remove it when no longer needed, and rotate any credentials that may have been exposed.

To verify database policies without Docker or Supabase credentials, run these commands from the repository root. The pinned PGlite runtime is used only by the test, and all fixtures run in memory.

```powershell
New-Item -ItemType Directory -Force backend/vector_store_cache/sql-runtime
npm pack @electric-sql/pglite@0.3.16 --pack-destination backend/vector_store_cache/sql-runtime
tar -xf backend/vector_store_cache/sql-runtime/electric-sql-pglite-0.3.16.tgz -C backend/vector_store_cache/sql-runtime
$env:MCPPRO_PGLITE_DIST = 'backend/vector_store_cache/sql-runtime/package/dist'
node backend/scripts/verify_database_policies.mjs
```

### Verification Commands

```bash
# Frontend unit tests, type-check, lint, and production build
npm run verify

# Backend tests (fully offline; pytest cache disabled by project config)
cd backend && .\venv\Scripts\python.exe -m pytest tests -q

# Browser E2E suite (starts its own dev server)
cd frontend && npx playwright test

# Start the stack locally
cd backend && python main.py        # FastAPI on :8000
cd backend && python run_mcp.py     # MCP server on :8001
cd frontend && npm run dev          # Next.js on :3000
```

---

### 1. Unified Local Execution (Docker Compose)

The easiest way to run the entire stack (Next.js frontend, FastAPI backend, and Qdrant vector store) is using Docker Compose:

```bash
# Clone the repository and navigate to root
cd MCPPRO

# Start all services in the background
docker compose up -d
```

Once running, access the services at:
*   **Frontend**: [http://localhost:3000](http://localhost:3000)
*   **FastAPI Backend**: [http://localhost:8000](http://localhost:8000)
*   **API Documentation**: [http://localhost:8000/docs](http://localhost:8000/docs)
*   **Qdrant Console**: [http://localhost:6333/dashboard](http://localhost:6333/dashboard)

---

### 2. Manual Development Setup

If you prefer to run the components manually for development:

#### A. Backend Setup
1. Navigate to the backend directory:
   ```bash
   cd backend
   ```
2. Create and activate a Python virtual environment:
   ```bash
   # Windows PowerShell
   python -m venv venv
   .\venv\Scripts\Activate.ps1

   # macOS/Linux
   python -m venv venv
   source venv/bin/activate
   ```
3. Install dependencies:
   ```bash
   pip install -r requirements.txt
   pip install -r requirements-mcp.txt
   ```
4. Copy the environment template and configure your keys:
   ```bash
   cp env.example .env
   # Edit the .env file with your API keys (OpenAI, Gemini, Supabase, etc.)
   ```
5. Start the backend services:
   ```bash
   # Start FastAPI Server (Port 8000)
   python main.py

   # Start MCP Server (Port 8001, optional in a separate shell)
   python run_mcp.py
   ```

#### B. Frontend Setup
1. Navigate to the frontend directory:
   ```bash
   cd ../frontend
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy the environment variables:
   ```bash
   cp env.example .env.local
   # Edit .env.local with Supabase keys and LLM settings
   ```
4. Start the Next.js development server:
   ```bash
   npm run dev
   ```
   Access the frontend at [http://localhost:3000](http://localhost:3000).

---

## Environment Variables Configuration

Both frontend and backend rely on configuration files (`.env` and `.env.local` respectively). Key configuration values include:

| Key | Description | Recommended / Example |
| :--- | :--- | :--- |
| `ENVIRONMENT` | Deployment environment | `development` / `production` |
| `DEFAULT_VECTOR_STORE` | Target vector database | `inmemory` / `qdrant` / `pinecone` |
| `DEFAULT_LLM_PROVIDER` | Default LLM service | `openai` / `gemini` / `anthropic` |
| `SUPABASE_URL` | Supabase API Endpoint | `https://your-project.supabase.co` |
| `SUPABASE_SERVICE_KEY` | Relational & logs storage key | `your-supabase-service-key` |
| `OPENAI_API_KEY` | OpenAI authentication | `sk-proj-...` |
| `GEMINI_API_KEY` | Gemini authentication | `AIzaSy...` |

> [!NOTE]
> Detailed database schemas (`database_setup.sql` and `supabase_vector_setup.sql`) are located under [backend/schemas](backend/schemas) to set up request tracking and `pgvector` tables on Supabase.

---

## CI/CD Pipeline

The project is configured with an automated CI/CD pipeline using GitHub Actions, located in [.github/workflows/ci-cd.yml](.github/workflows/ci-cd.yml). 

The pipeline runs validation steps on every push and pull request to `main`, `master`, and `dev` branches:
- **Backend CI**: Sets up Python 3.12, installs dependencies, compiles backend code, and executes the backend test suite.
- **Frontend CI**: Sets up Node 22, synchronizes dependencies, validates TypeScript types, runs unit tests, and compiles Next.js production builds.

---

## RAG Evaluation & Diagnostics

To verify the quality and latency of the RAG (Retrieval-Augmented Generation) search engine, run the automated evaluation runner:

```bash
cd backend
python scripts/evaluate_rag.py
```

This evaluations suite tests index latency, query-answering latency, and cosine similarity relevancy score against a golden dataset of target documents.

---

## Production Readiness

For production deployments, high-availability architecture, failover guidelines, and scaling checklists, please consult the complete [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md).
