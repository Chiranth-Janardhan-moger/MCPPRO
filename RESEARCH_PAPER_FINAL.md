# Counting the Full Cost of Tool-Calling Retrieval

Research draft · Artifact: MCPPRO · Not ready for submission

## Abstract

Single-pass retrieval-augmented generation (RAG) builds one context and calls a model once. A tool-calling pipeline can retrieve more evidence as it works, but later requests can resend earlier tool results and model outputs. We derive the resulting token growth under full history replay, report reproducible local checks, and measure both paths on a three-query live pilot. The pilot checks the measurement setup; it does not estimate general answer quality or validate a routing policy.

## 1. Token accounting under full history replay

Consider an agent making $T$ model calls. Let $S$ be the static system prompt and tool schema, $Q$ the original query, $A_i$ the output of call $i$ retained for subsequent calls, and $C_i$ the tool results appended after that call. Using additive token lengths and ignoring serialization overhead, the cumulative **input** volume is

$$ T(|S| + |Q|) + \sum_{i=1}^{T-1}(T-i)(|A_i|+|C_i|). $$

Every tool result is counted once for each later call that includes it. If the result size stays approximately constant and every call includes the full history, its cumulative contribution grows as $T(T-1)/2$, while a fixed schema grows linearly. This is a property of the replay model, not a claim about observed workloads. History truncation, caching, provider serialization, and different input/output prices can change the relationship between logical token volume and billed cost. A measurement of total cost must also account for model output from each call, including the final answer, and any tool or retrieval charges.

## 2. What the local artifacts establish

### Tenant-scoped retrieval

The in-memory stress fixture compares applying the ownership filter before ranking with filtering a global top-$k$ afterward. It uses three distinct queries, hand-constructed cross-tenant distractors, and deterministic feature-hashing embeddings. A hit is an owned chunk labeled relevant appearing in the returned top five. At both 100 and 1,000 chunks, all three queries hit with prefiltering and none with postfiltering. On the recorded 1,000-chunk run, median ranking time was 7.66 ms with prefiltering versus 22.89 ms with postfiltering. The fixture shows how stronger unrelated matches can crowd the global candidate list. It does not measure model answer quality or hosted vector-store latency. See the [method and results](RESEARCH_REPRODUCTION.md#reproduce-the-scoped-retrieval-experiment).

The [tenant-count and overlap sweep](RESEARCH_REPRODUCTION.md#reproduce-the-tenant-count-and-document-overlap-sweep) compares the same approach against deeper global searches. With 24 tenants and fully overlapping policy topics, prefiltering found the correct policy in 64/64 queries and returned five eligible chunks each time. Global retrieval followed by filtering found the policy in 9/64 queries at candidate depth 5, 52/64 at depth 20, and 64/64 at depth 100. At depth 100, the final context still contained fewer than five eligible chunks in 51/64 queries. At the same tenant count with no additional topic overlap, the depth-100 path instead underfilled 4/64 queries. These paired conditions show how top-five hits and context completeness can diverge on a synthetic workload. No model received any candidates; the sweep does not measure downstream answer quality.

The [two-evidence live pilot](RESEARCH_REPRODUCTION.md#reproduce-the-two-evidence-answer-pilot) tests downstream answers on a separate synthetic workload. The model returned grounded exact pairs on 8/8 questions with prefiltering, 0/8 with global depth 20 followed by filtering, 8/8 with depth 100, and 8/8 with oracle evidence. The depth-100 context contained fewer than five eligible chunks in 6/8 cases but retained both required facts in all cases. At depth 20, none of the contexts included both facts; the model emitted the required standalone `UNKNOWN` in 2/8 cases, and a partial or double-`UNKNOWN` response in the other six. That is an abstention-format failure, not evidence that the model invented a code. In this pilot, having both facts was more informative than context length alone. All outgoing contexts passed the ownership check, and all 32 requests returned responses. One model and eight templated questions are insufficient to generalize this result.

### Query-router checks

MCPPRO's application router chooses between direct, document-backed, and online responses. The fast path defers to a model when its rules do not resolve the intent. On 20 handwritten development cases, it returned a route on 15 and deferred on five, matching the expected behavior in all 20. The cases were written alongside the implementation, so this result is regression evidence only. It measures neither the fallback model nor a policy for choosing single-pass versus agentic execution. See the [fixture and command](RESEARCH_REPRODUCTION.md#reproduce-the-query-router-regression-fixture).

### Paired RAG measurement check

On three synthetic queries with scripted model responses, the single-pass path made one model call per query. The retrieval-only agent made four calls on each one-lookup case and six on the two-lookup case, including retrieval summaries and final formatting. This verifies that the [paired harness](RESEARCH_REPRODUCTION.md#reproduce-the-paired-rag-pilot) accounts for those additional calls. It does not measure token usage, model quality, or production latency.

In a separate live run with `openai/gpt-4.1-mini` through OpenRouter, both paths matched all three expected codes. Single-pass made one model call per question; the retrieval-only agent made four, including one retrieval operation per question even on the linked-code case. Across three paired queries, median end-to-end time was 1.00 s single-pass versus 4.57 s agentic, and median summed provider-reported input and output tokens were 1,234 versus 2,300. The corpus has five synthetic chunks and the run has three questions. These figures do not establish general quality equivalence, billing differences, or an advantage for either route on harder queries.

### Document-cache replay

In eight local cold/warm pairs on a synthetic 113 KB document, the warm path restored the same 150 chunks into a fresh index without a repeat download or document embedding. Median pipeline time was about 49 ms warm versus 488 ms cold. This [cache benchmark](RESEARCH_REPRODUCTION.md#reproduce-the-document-cache-benchmark) uses loopback HTTP and a scripted answer. The timing isolates local cache reuse from live model effects.

## 3. Historical cost–utility simulation

The local legacy script `benchmarks/scripts/pilot_cost_utility_analysis.py` assigns four query profiles and samples F1, token counts, and latency from configured assumptions or formulas. Question sources inform the strata, but the script does not run either answer pipeline or score its answers. Its aggregate JSON is `benchmarks/results/pilot_cost_utility_report.json`. These legacy files are in a locally ignored directory and may not be present in a clean checkout.

The sweep computes $U = \mathrm{F1} - \lambda \cdot \mathrm{tokens}/10{,}000$. For each simulated query, an oracle observes both routes' utilities and chooses their maximum. This makes the oracle's gain over always choosing single-pass nonnegative by construction. The previously reported utility gain of +0.2247 and mean long-document cost of 51,623 tokens are outputs of that simulation, not provider measurements. Its bootstrap interval describes variation within the simulation and does not establish an empirical improvement or a deployable router's performance.

## 4. Experiments needed before submission

1. Freeze the corpus and query split. Record dataset revisions, licenses, evaluation units, and the labeling or scoring procedure before running comparisons.
2. Run both pipelines on the same queries and model configuration. Record paired answers, scores, tool calls, elapsed time, and provider-reported usage. Report failures and missing usage rather than dropping them silently.
3. Compare always-single-pass, always-agentic, an input-only policy evaluated on held-out data, and the oracle as an upper bound. Include routing latency and token cost for the input-only policy.
4. Publish reproducible commands and permitted raw artifacts, including run configuration, code revision, and per-query outcomes. Estimate uncertainty over independent queries or documents, not over timing repetitions of the same query.
