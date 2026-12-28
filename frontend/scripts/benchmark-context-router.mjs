import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { classifyFastPath } from '../lib/ai/context-router-fast-path.ts';

// Handwritten development cases; null means this fast path should defer.
const cases = [
  ['greeting', '  Hello!  ', 'DIRECT'],
  ['thanks', 'Thank you.', 'DIRECT'],
  ['javascript', 'Write a JavaScript function that adds two numbers', 'DIRECT'],
  ['framework', 'Create a Next.js component', 'DIRECT'],
  ['debug', 'Debug this Bash script', 'DIRECT'],
  ['document-summary', 'Summarize my PDF', 'RAG'],
  ['document-lookup', 'Where are the limits in the handbook?', 'RAG'],
  ['knowledge-base', 'Find the answer from the knowledge base', 'RAG'],
  ['document-code', 'Explain the SQL query in the manual', 'RAG'],
  ['documents-search', 'Search my documents for the January report', 'RAG'],
  ['weather', 'What is the weather in Pune?', 'ONLINE'],
  ['stock-price', 'What is the current stock price?', 'ONLINE'],
  ['news-apostrophe', 'Show today’s headlines', 'ONLINE'],
  ['news-code', 'Write a Python summary of today’s headlines', 'ONLINE'],
  ['news-topic', 'Find the latest news about rail service', 'ONLINE'],
  ['mixed-sources', 'Compare today’s headlines with the claims in the document', null],
  ['keyword-prefix', 'Explain the reactor design', null],
  ['underspecified', 'What about that one?', null],
  ['unsupported-paraphrase', 'Could you check the warranty terms I uploaded earlier?', null],
  ['empty', ' ', null],
];

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const results = cases.map(([id, query, expected]) => ({ id, query, expected, actual: classifyFastPath(query) }));
const accepted = results.filter(({ actual }) => actual !== null);
const mismatches = results.filter(({ actual, expected }) => actual !== expected);

console.log(JSON.stringify({
  fixture: 'Handwritten development regression cases, not a held-out evaluation',
  runtime: process.version,
  sourceSha256: sha256(new URL('../lib/ai/context-router-fast-path.ts', import.meta.url)),
  fixtureSha256: sha256(new URL(import.meta.url)),
  total: results.length,
  accepted: accepted.length,
  coverage: accepted.length / results.length,
  acceptedAgreement: accepted.length ? accepted.filter(({ actual, expected }) => actual === expected).length / accepted.length : null,
  mismatches: mismatches.length,
  results,
}, null, 2));

if (mismatches.length) process.exitCode = 1;
