# Reproduce the scoped retrieval experiment

From the repository root on Windows, use the project's Python environment:

```powershell
cd backend
.\venv\Scripts\python.exe scripts/benchmark_scoped_retrieval.py --output research-scoped-retrieval.json
```

The experiment runs entirely locally. It compares ranking across the shared index followed by ownership filtering with filtering candidates by ownership before ranking. Both paths call the same in-memory ranking implementation with deterministic feature-hashing embeddings. Each corpus contains three owned chunks and distractors for a second tenant. The distractors deliberately contain exact matches to reproduce a crowded candidate list. The two paths alternate order after warm-up to reduce order effects.

The [result artifact](backend/research-scoped-retrieval.json) records corpus sizes, query and repetition counts, median and p95 latency, hit counts, runtime metadata, and source hashes. A hit means the returned top five include an owned chunk labeled relevant to the query. This stress fixture measures ranking and filtering on one host using three distinct queries. Repetitions characterize timing variation. General retrieval quality, full request latency, and routing or model cost require separate experiments.

## Reproduce the tenant-count and document-overlap sweep

```powershell
cd backend
.\venv\Scripts\python.exe scripts/benchmark_tenant_retrieval.py --output research-tenant-retrieval.json
```

The [sweep report](backend/research-tenant-retrieval.json) compares ownership filtering before ranking with global retrieval at candidate depths 5, 20, and 100 followed by the same ownership rule. The requested context size is five. Four tenants ask questions about eight policy topics, each in two phrasings, for 64 tenant–question pairs per scenario. The corpus includes current, retired, and shared policies. It grows from four to 24 tenants, and the 24-tenant workloads vary how often additional tenants' policies use the same topic wording. Those phrasings and document templates are synthetic and correlated, so the 64 rows are not independent evidence of population-level quality.

The report records whether the intended current policy was returned, whether the context contained fewer than five results, how many disallowed candidates the ranker surfaced before postfiltering, and local timing. An out-of-scope candidate is a boundary-crossing signal at the candidate stage, not a disclosure to a model: this experiment sends no model requests and checks all candidates remaining after filtering against the ownership rule. The measurements use exact in-memory retrieval with feature-hashing embeddings; they are not a comparison of approximate indexes or hosted databases.

## Reproduce the two-evidence answer pilot

```powershell
cd backend
.\venv\Scripts\python.exe scripts/benchmark_tenant_answers.py --output research-tenant-answers-fixture.json
.\venv\Scripts\python.exe scripts/benchmark_tenant_answers.py --live --output research-tenant-answers-openrouter.json
```

The first command records retrieval without a provider. The second requires `OPENROUTER_API_KEY` and sends at most 32 short requests (48 generated tokens each, no client retries) with synthetic excerpts only. It tests eight questions across four requesting tenants in a 24-tenant index. Each question needs two separately stored, seeded random codes. The model never sees the reference labels or internal chunk IDs. The treatments are tenant prefiltering, global candidate depths 20 and 100 followed by tenant filtering, and an oracle containing the two labeled excerpts. Methods rotate over query positions; all use the same model, question, and answer instructions. Only authorized synthetic chunks may enter a request. A grounded exact match requires both evidence chunks and the exact code pair; `UNKNOWN` is scored separately as correct abstention when either required chunk is missing. Errors are retained in the report.

The [retrieval-only report](backend/research-tenant-answers-fixture.json) and [live OpenRouter report](backend/research-tenant-answers-openrouter.json) have identical context IDs per query and strategy. The live report includes the responses, usage, and separate local retrieval and remote model timings. Compare retrieval times only within this pilot; provider latencies were observed sequentially and do not isolate retrieval treatment effects.

## Reproduce the query-router regression fixture

With Node.js 24, run this from the repository root:

```powershell
node frontend/scripts/benchmark-context-router.mjs
```

This runs the application's actual deterministic fast path without credentials or network access. The report includes individual predictions, coverage, agreement among accepted cases, and SHA-256 hashes of the source and fixture. The 20 handwritten development cases include source conflicts and keyword-prefix false positives. A `null` prediction means the fast path defers. The fixture exits nonzero if any route or deferral differs from the explicit expectation. Its results do not estimate production accuracy, end-to-end latency, provider cost, or the quality of the fallback classifier.

## Reproduce the paired RAG pilot

```powershell
cd backend
.\venv\Scripts\python.exe scripts/benchmark_paired_rag.py --output research-paired-rag-fixture.json
```

The same synthetic documents and three questions go through single-pass retrieval and the production worker loop with only the retrieval tool enabled. Both paths use the same deterministically embedded store and a per-search limit of two chunks. The report records every model call, including retrieval summaries and final formatting, and retains missing usage as `null`. The expected answer is a short code; exact match ignores surrounding whitespace and letter case. The offline provider has scripted lookup queries and knows the expected answer, so [this run](backend/research-paired-rag-fixture.json) validates the benchmark wiring and call counts only.

To run the same pilot on a tool-capable local model already available in LM Studio at `127.0.0.1:1234`, supply its exact loaded model ID:

```powershell
.\venv\Scripts\python.exe scripts/benchmark_paired_rag.py --local-model <model-id> --output research-paired-rag-local.json
```

The pilot uses only the synthetic corpus, temperature zero, and no web tools. Local model usage remains `null` if the server does not report it. The tiny corpus is for checking the measurement setup; a held-out corpus and repeated provider-backed runs are still required for paper claims.

To run the bounded pilot against OpenRouter using the configured `OPENROUTER_API_KEY`:

```powershell
.\venv\Scripts\python.exe scripts/benchmark_paired_rag.py --openrouter-model openai/gpt-4.1-mini --output research-paired-rag-openrouter.json
```

This sends only the synthetic corpus and prompts to OpenRouter. It uses no web tools, at most 10 client model calls per route, no client retries, and at most 256 generated tokens per call. The [live report](backend/research-paired-rag-openrouter.json) contains per-question exact matches, wall times, model-call stages, and provider-reported usage. It is a three-question pilot, not a held-out benchmark or a measurement of price.

## Reproduce the document-cache benchmark

```powershell
cd backend
.\venv\Scripts\python.exe scripts/benchmark_document_cache.py --output research-document-cache.json
```

The script serves one synthetic text document over loopback. Each cold/warm pair uses a unique URL and starts with an empty in-memory index on both paths. The cold path downloads, parses, chunks, embeds, ranks, and writes a disk snapshot. The warm path loads that snapshot and ranks the same chunks. Both use 256-dimensional feature hashing and a scripted answer that checks the retrieved evidence. The first pair is discarded as warm-up.

The [eight-pair report](backend/research-document-cache.json) records the observed times, download counts, document embedding counts, and source hashes. In that run, the warm median was about 49 ms versus 488 ms cold. Each warm run retrieved the answer without downloading the document or embedding any of its 150 chunks (both routes still embed the question). The timings include local file and loopback costs and do not predict model, browser, or hosted vector-store latency.

## Reproduce the browser chat fixture

Follow the [loopback browser setup](README.md) and point `MCPPRO_BROWSER_REPORT` to a local output file. The [recorded run](frontend/research-browser-chat-fixture.json) sent five warm successful messages after verifying recovery from a failed provider response and storage acknowledgments. Timing begins before pressing Enter and ends when Playwright observes the reply or the composer re-enables after its save. The route, provider SDK, stream parsing, and server actions are real; the provider responses, Auth, and storage are scripted. These measurements include browser automation overhead and cannot be used as estimates of live-provider latency or tail latency.
