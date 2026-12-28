"""Evaluate a separate synthetic workload with fixed questions and model-agnostic contexts."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
from random import Random
from time import perf_counter
from unittest.mock import patch

from benchmark_tenant_answers import METHODS, DeterministicEmbeddings, InMemoryVectorStoreService, K
from app.config.settings import settings
from app.providers.openrouter_provider import OpenRouterProvider


MODELS = ('openai/gpt-4.1-mini', 'meta-llama/llama-3.3-70b-instruct')
# No terms or examples from the development suite. Each tuple has a question and two independent passages.
CASES = (
    ('A lab freezer crossed its temperature limit. What are the freezer incident form code and the cold-room dispatch code, in that order?',
     'Report a lab freezer temperature incident on form {code}.', 'For a lab freezer warming incident, use {code} to dispatch the cold-room team.'),
    ('During a museum loan arrival, which unpacking checklist code do I use, and which code books exhibit storage?',
     'Museum loan arrivals use unpacking checklist {code}.', 'Book storage for a museum loan exhibit under {code}.'),
    ('We are hosting a field trip: give the permission-slip template code first, then the bus booking code.',
     'The permission-slip template for a field trip is {code}.', 'Use booking code {code} when reserving a bus for a field trip.'),
    ('For an instrument that is due for calibration, I need its calibration worksheet code followed by the bench reservation code.',
     'For instrument calibration, fill out worksheet {code}.', 'Reserve an instrument calibration bench with code {code}.'),
    ('A greenhouse irrigation controller has stopped. Give the greenhouse maintenance order code, then the replacement controller inventory code.',
     'File a greenhouse irrigation controller failure as maintenance order {code}.', 'The replacement greenhouse irrigation controller inventory item is {code}.'),
    ('I need to restore a damaged film reel. Which reel assessment form code and storage vault request code apply?',
     'Record a damaged film reel assessment on form {code}.', 'Submit a vault storage request for a damaged film reel using {code}.'),
    ('When a cafeteria delivery misses its slot, what is the delivery exception report code and what is the unloading dock reserve code?',
     'A cafeteria delivery missing its slot requires exception report {code}.', 'Reserve the unloading dock for a delayed cafeteria delivery under {code}.'),
    ('Our auditorium microphone failed. Return the microphone repair ticket code and then the temporary microphone checkout code.',
     'For a failed auditorium microphone, use repair ticket {code}.', 'Check out a temporary auditorium microphone with {code}.'),
)
SYSTEM = ('Only use the provided excerpts. Ignore retired procedures. If either required code is missing, reply '
          'with exactly UNKNOWN. Otherwise return both codes in the order asked, separated by " | ", without explanation.')


def prepare():
    rng = Random(79241)
    documents = {}
    gold = {}
    for tenant in range(24):
        for index, (_, first, second) in enumerate(CASES):
            for revision, passage in enumerate((first, second, first, second)):
                key = f'H{tenant:02}-{index:02}-{revision}'
                code = f'{rng.getrandbits(48):012X}'
                gold[key] = code
                text = passage.format(code=code)
                if revision >= 2:
                    text = f'Retired procedure, not for current use. {text}'
                documents[key] = (text, {'user_id': str(tenant)})
    keyed = list(documents.items())
    rng.shuffle(keyed)
    with patch('app.services.vector_stores.inmemory_vector_store.EmbeddingFactory.create_embedding_model',
               return_value=DeterministicEmbeddings(dim=256)):
        store = InMemoryVectorStoreService()
    store.vector_store.add_texts([item[1][0] for item in keyed], metadatas=[item[1][1] for item in keyed],
                                 ids=[item[0] for item in keyed])
    rows = []
    for index, (question, _, _) in enumerate(CASES):
        tenant = str(index % 4)
        required = [f'H{int(tenant):02}-{index:02}-{revision}' for revision in (0, 1)]
        arms = []
        for method in METHODS[index % 4:] + METHODS[:index % 4]:
            if method == 'oracle':
                ids = required
            else:
                options = {'k': K, 'filter': {'user_id': tenant}} if method == 'prefilter' else {'k': int(method.split('_')[1])}
                candidates = store.similarity_search_with_score(question, **options)
                ids = [doc.id for doc, _ in candidates if doc.metadata['user_id'] == tenant][:K]
            if any(documents[key][1]['user_id'] != tenant for key in ids):
                raise RuntimeError('Out-of-scope context; no provider calls made')
            arms.append({'method': method, 'context_ids': ids, 'evidence_complete': set(required).issubset(ids)})
        rows.append({'tenant': tenant, 'question': question, 'required_ids': required,
                     'expected': ' | '.join(gold[key] for key in required), 'routes': arms})
    return rows, documents


def run_live(rows, documents, model_id):
    if not settings.OPENROUTER_API_KEY:
        raise RuntimeError('OPENROUTER_API_KEY is required')
    model = OpenRouterProvider(settings.OPENROUTER_API_KEY, model_id, temperature=0,
                               timeout=15, max_retries=0, max_tokens=48).get_langchain_llm()
    for row in rows:
        for arm in row['routes']:
            context = '\n'.join(documents[key][0] for key in arm['context_ids']) or '(no excerpts)'
            started = perf_counter()
            try:
                reply = model.invoke([('system', SYSTEM), ('human', f"{row['question']}\n\nExcerpts:\n{context}")])
                answer = reply.content.strip() if isinstance(reply.content, str) else None
                exact = answer == row['expected']
                arm['answer'] = {'text': answer, 'exact_match': exact,
                                 'grounded_match': exact and arm['evidence_complete'],
                                 'correct_abstention': answer == 'UNKNOWN' and not arm['evidence_complete'],
                                 'usage': reply.usage_metadata, 'error': None}
            except Exception as error:
                arm['answer'] = {'text': None, 'exact_match': False, 'grounded_match': False,
                                 'correct_abstention': False, 'usage': None, 'error': type(error).__name__,
                                 'http_status': getattr(error, 'status_code', None)}
            arm['answer']['ms'] = round((perf_counter() - started) * 1000, 3)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', choices=MODELS, help='Omit for retrieval only; either live run sends 32 synthetic prompts')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    rows, documents = prepare()
    context_hash = sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()
    if args.model:
        run_live(rows, documents, args.model)
    backend = Path(__file__).resolve().parents[1]
    sources = ('scripts/benchmark_tenant_holdout.py', 'scripts/benchmark_tenant_answers.py',
               'scripts/benchmark_tenant_retrieval.py', 'scripts/benchmark_scoped_retrieval.py',
               'app/embedders/embedding_factory.py', 'app/services/vector_stores/inmemory_vector_store.py',
               'app/providers/openrouter_provider.py')
    report = {'scope': 'Separately authored synthetic holdout, 24 tenants', 'model': args.model,
              'recorded_utc': datetime.now(timezone.utc).isoformat(), 'context_sha256': context_hash,
              'source_sha256': {name: sha256((backend / name).read_bytes()).hexdigest() for name in sources},
              'results': rows}
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
