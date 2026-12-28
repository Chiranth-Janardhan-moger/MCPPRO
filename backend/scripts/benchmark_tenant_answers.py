"""Compare grounded answers across tenant retrieval strategies on synthetic policies."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
from random import Random
from time import perf_counter
from unittest.mock import patch

from benchmark_tenant_retrieval import DeterministicEmbeddings, InMemoryVectorStoreService, K, TOPICS, workload
from app.config.settings import settings
from app.providers.openrouter_provider import OpenRouterProvider


MODEL = 'openai/gpt-4.1-mini'
METHODS = ('prefilter', 'postfilter_20', 'postfilter_100', 'oracle')
SYSTEM = ('Answer using only the provided excerpts. Ignore retired policy versions. If either requested code is '
          'missing, answer exactly UNKNOWN. Otherwise answer only the two codes, reference first and escalation '
          'second, separated by " | ". Do not infer codes or add explanation.')


def setup():
    records, _ = workload(24, 1.0)
    rng = Random(57139)
    codes = {}
    chunks = {}
    for key, text, metadata in records:
        if metadata.get('is_global'):
            chunks[key] = (text, metadata)
            continue
        _, topic, revision = key.split('-')
        subject = '; '.join(TOPICS[int(topic)])
        value = f'{rng.getrandbits(48):012X}'
        codes[key] = value
        template = {'00': f'Current approved policy for {subject}. The reference code is',
                    '01': f'Current approved policy addendum for {subject}. The escalation code is'}
        chunks[key] = (f'{template.get(revision, f"Retired policy for {subject}. The previous code was")} {value}.', metadata)

    with patch('app.services.vector_stores.inmemory_vector_store.EmbeddingFactory.create_embedding_model',
               return_value=DeterministicEmbeddings(dim=256)):
        store = InMemoryVectorStoreService()
    texts, metadata = zip(*chunks.values())
    store.vector_store.add_texts(list(texts), metadatas=list(metadata), ids=list(chunks))
    return store, chunks, codes


def experiment(model=None):
    store, chunks, codes = setup()
    results = []
    for topic, phrases in enumerate(TOPICS):
        tenant = topic % 4
        evidence = [f'R{tenant:02}-{topic:02}-{revision}' for revision in ('00', '01')]
        expected = ' | '.join(codes[key] for key in evidence)
        question = f'What are the current approved reference code and escalation code for {phrases[topic % 2]}?'
        shift = topic % len(METHODS)
        rows = []
        for method in METHODS[shift:] + METHODS[:shift]:
            started = perf_counter()
            if method == 'oracle':
                ids = evidence
            else:
                if method == 'prefilter':
                    candidates = store.similarity_search_with_score(question, k=K, filter={'user_id': str(tenant)})
                else:
                    candidates = store.similarity_search_with_score(question, k=int(method.split('_')[1]))
                ids = [doc.id for doc, _ in candidates if doc.metadata.get('is_global') is True
                       or doc.metadata.get('user_id') == str(tenant)][:K]
            # Check the actual outgoing context, including the oracle, before any provider call.
            if any(meta.get('is_global') is not True and meta.get('user_id') != str(tenant)
                   for _, meta in (chunks[key] for key in ids)):
                raise RuntimeError('Out-of-scope context; benchmark stopped')
            retrieval_ms = round((perf_counter() - started) * 1000, 3)
            evidence_complete = set(evidence).issubset(ids)
            row = {'method': method, 'context_ids': ids, 'evidence_complete': evidence_complete,
                   'retrieval_ms': retrieval_ms, 'model': None}
            if model is not None:
                context = '\n'.join(chunks[key][0] for key in ids) or '(no excerpts)'
                started = perf_counter()
                try:
                    response = model.invoke([('system', SYSTEM), ('human', f'{question}\n\nExcerpts:\n{context}')])
                    answer = response.content.strip() if isinstance(response.content, str) else None
                    match = answer == expected
                    row['model'] = {'answer': answer, 'exact_match': match, 'grounded_match': match and evidence_complete,
                                    'correct_abstention': answer == 'UNKNOWN' and not evidence_complete,
                                    'usage': response.usage_metadata, 'error': None}
                except Exception as error:
                    row['model'] = {'answer': None, 'exact_match': False, 'grounded_match': False,
                                    'correct_abstention': False, 'usage': None, 'error': type(error).__name__,
                                    'http_status': getattr(error, 'status_code', None)}
                row['model']['ms'] = round((perf_counter() - started) * 1000, 3)
            rows.append(row)
        results.append({'tenant': tenant, 'question': question, 'expected': expected, 'required_ids': evidence, 'routes': rows})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='Send the synthetic excerpts to OpenRouter')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    model = None
    if args.live:
        if not settings.OPENROUTER_API_KEY:
            parser.error('Configure OPENROUTER_API_KEY before the live pilot')
        model = OpenRouterProvider(settings.OPENROUTER_API_KEY, MODEL, temperature=0,
                                   timeout=15, max_retries=0, max_tokens=48).get_langchain_llm()
    root = Path(__file__).resolve().parents[1]
    sources = ('scripts/benchmark_tenant_answers.py', 'scripts/benchmark_tenant_retrieval.py',
               'scripts/benchmark_scoped_retrieval.py', 'app/services/vector_stores/inmemory_vector_store.py',
               'app/embedders/embedding_factory.py', 'app/providers/openrouter_provider.py')
    report = {'scope': 'Synthetic two-evidence, 24-tenant pilot', 'provider': 'OpenRouter' if args.live else None,
              'model': MODEL if args.live else None, 'measured_at_utc': datetime.now(timezone.utc).isoformat(),
              'max_model_requests': 32, 'source_sha256': {p: sha256((root / p).read_bytes()).hexdigest() for p in sources},
              'results': experiment(model)}
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
