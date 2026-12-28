import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  key: vi.fn(),
  generate: vi.fn(),
}));
vi.mock('@/lib/services/admin-settings', () => ({
  getSystemSettings: mocks.settings,
  getEffectiveApiKey: mocks.key,
}));
vi.mock('ai', () => ({ generateText: mocks.generate }));
vi.mock('@ai-sdk/openai', () => ({ createOpenAI: () => () => ({ fixture: true }) }));

import { classifyQueryContext } from '@/lib/ai/context-router';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.settings.mockResolvedValue({ routing: { enabled: true, provider: 'openai', model: 'fixture' } });
  mocks.key.mockResolvedValue('fixture-key');
});

describe('context routing', () => {
  it('skips settings and model access for empty input', async () => {
    await expect(classifyQueryContext('  ')).resolves.toMatchObject({ route: 'DIRECT' });
    expect(mocks.settings).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it.each([
    ['Hello', 'DIRECT'],
    ['Summarize the document', 'RAG'],
    ['What is the weather in Bangalore?', 'ONLINE'],
    ['what is the wether today here and compare to the last 7 days', 'ONLINE'],
    ['Explain the SQL query in the manual', 'RAG'],
    ['Write a Python summary of today’s headlines', 'ONLINE'],
  ])('resolves obvious intent for %s without a provider', async (query, route) => {
    await expect(classifyQueryContext(query)).resolves.toMatchObject({ route, providerUsed: 'fast-path' });
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it.each([
    'Explain the reactor design',
    'Compare today’s headlines with the claims in the document',
  ])('defers %s to the provider', async (query) => {
    mocks.generate.mockResolvedValueOnce({ text: '{"route":"RAG"}' });
    await expect(classifyQueryContext(query)).resolves.toMatchObject({ route: 'RAG', providerUsed: 'openai' });
    expect(mocks.generate).toHaveBeenCalledOnce();
  });

  it('bounds the provider request and tolerates multipart context and malformed fields', async () => {
    const query = 'Find a relevant entry about equipment reimbursement';
    mocks.generate.mockResolvedValueOnce({ text: '{"route":"RAG","refined_query":12}' });
    await expect(classifyQueryContext(query, [
      { role: 'user', content: [{ type: 'text', text: 'multipart fixture' }] },
    ])).resolves.toMatchObject({ route: 'RAG', refinedQuery: query });
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({
      abortSignal: expect.any(AbortSignal),
      maxRetries: 0,
      maxTokens: 150,
    }));
  });
});
