"""Sweep tenant count and document overlap using the in-memory retriever."""

import argparse
from collections import defaultdict
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
import platform
from random import Random
from statistics import median, quantiles
import sys
from time import perf_counter
from unittest.mock import patch

from benchmark_scoped_retrieval import DeterministicEmbeddings, InMemoryVectorStoreService


TOPICS = [
    ('travel reimbursement', 'business trip expenses'),
    ('equipment return', 'handing back company devices'),
    ('office access', 'entering the building'),
    ('remote work', 'working from home'),
    ('supplier approval', 'authorizing a vendor'),
    ('data retention', 'keeping archived records'),
    ('incident escalation', 'reporting a serious outage'),
    ('training allowance', 'budget for professional courses'),
]
K = 5
DEPTHS = (5, 20, 100)
SEED = 2026


def workload(tenant_count, overlap):
    rng = Random(SEED)
    records = []
    for tenant in range(tenant_count):
        for topic, (primary, paraphrase) in enumerate(TOPICS):
            for revision in range(4):
                subject = (f'{primary}; {paraphrase}' if tenant < 4 or rng.random() < overlap
                           else f'archive register division {tenant} class {topic}')
                status = 'Current approved policy' if revision == 0 else 'Retired historical version'
                code = f'R{tenant:02}-{topic:02}-{revision:02}'
                records.append((code, f'{status} for {subject}. The reference code is {code}.',
                                {'user_id': str(tenant), 'is_global': False}))
    for topic, (primary, _) in enumerate(TOPICS):
        code = f'shared-{topic}'
        records.append((code, f'Company handbook about {primary}. Contact support for policy questions.',
                        {'is_global': True}))
    rng.shuffle(records)
    queries = [(str(tenant), f'R{tenant:02}-{topic:02}-00', f'What is the current approved reference code for {phrase}?')
               for tenant in range(4) for topic, phrases in enumerate(TOPICS) for phrase in phrases]
    return records, queries


def run_case(tenant_count, overlap):
    with patch('app.services.vector_stores.inmemory_vector_store.EmbeddingFactory.create_embedding_model',
               return_value=DeterministicEmbeddings(dim=256)):
        store = InMemoryVectorStoreService()
    records, queries = workload(tenant_count, overlap)
    ids, texts, metadata = zip(*records)
    store.vector_store.add_texts(list(texts), metadatas=list(metadata), ids=list(ids))
    methods = [('prefilter', None), *((f'postfilter_{depth}', depth) for depth in DEPTHS)]

    def evaluate(method, query):
        tenant, evidence, prompt = query
        name, depth = method
        started = perf_counter()
        if depth is None:
            candidates = store.similarity_search_with_score(prompt, k=K, filter={'user_id': tenant})
        else:
            candidates = store.similarity_search_with_score(prompt, k=depth)
        is_allowed = lambda doc: doc.metadata.get('is_global') is True or doc.metadata.get('user_id') == tenant
        outside = sum(not is_allowed(doc) for doc, _ in candidates)
        if depth is None:
            assert outside == 0, 'Prefilter returned an out-of-scope candidate'
        context = [doc for doc, _ in candidates if is_allowed(doc)][:K]
        assert all(is_allowed(doc) for doc in context)
        return {'method': name, 'ms': round((perf_counter() - started) * 1000, 3),
                'hit': any(doc.id == evidence for doc in context), 'underfilled': len(context) < K,
                'out_of_scope_candidates': outside}

    for method in methods:
        evaluate(method, queries[0])  # untimed warm-up
    rows = []
    by_method = defaultdict(list)
    for index, query in enumerate(queries):
        shift = index % len(methods)
        measurements = [evaluate(method, query) for method in methods[shift:] + methods[:shift]]
        for item in measurements:
            by_method[item['method']].append(item)
        rows.append({'tenant': query[0], 'expected_id': query[1], 'query': query[2], 'routes': measurements})
    stats = {}
    for name, items in by_method.items():
        ms = [item['ms'] for item in items]
        stats[name] = {'hit_at_5': sum(item['hit'] for item in items) / len(items),
                       'underfilled_at_5': sum(item['underfilled'] for item in items) / len(items),
                       'median_ms': round(median(ms), 3),
                       'p95_ms': round(quantiles(ms, n=100, method='inclusive')[94], 3),
                       'mean_out_of_scope_candidates': round(sum(item['out_of_scope_candidates'] for item in items) / len(items), 2)}
    return {'tenants': tenant_count, 'chunks': len(records), 'additional_tenant_overlap': overlap,
            'eligible_fraction': (len(TOPICS) * 5) / len(records), 'queries': len(rows), 'stats': stats, 'rows': rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    sources = ('scripts/benchmark_tenant_retrieval.py', 'scripts/benchmark_scoped_retrieval.py',
               'app/services/vector_stores/inmemory_vector_store.py', 'app/embedders/embedding_factory.py')
    report = {'scope': 'Synthetic retrieval stress test, exact in-memory search, no model calls',
              'seed': SEED, 'top_k': K, 'global_candidate_depths': DEPTHS,
              'platform': platform.platform(), 'python': platform.python_version(),
              'langchain_core': version('langchain-core'),
              'source_sha256': {path: sha256((root / path).read_bytes()).hexdigest() for path in sources},
              'scenarios': [run_case(tenants, overlap) for tenants, overlap in ((4, 1.0), (24, 0.0), (24, 0.5), (24, 1.0))]}
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
