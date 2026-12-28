import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ connect: vi.fn(), from: vi.fn(), upsert: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServer: db.connect }));

import { saveChatMessage } from '@/app/chat/actions';

const conversation = '10000000-0000-4000-8000-000000000000';
const message = { id: '20000000-0000-4000-8000-000000000000', role: 'user', content: 'Hello' };

beforeEach(() => {
  vi.resetAllMocks();
  db.connect.mockResolvedValue({ from: db.from });
  db.from.mockReturnValue({ upsert: db.upsert });
  db.upsert.mockResolvedValue({ error: null });
});

describe('chat persistence', () => {
  it('writes an idempotent user row and discards user tool data', async () => {
    await expect(saveChatMessage({ ...message, toolInvocations: [{}] }, conversation)).resolves.toBe(true);
    expect(db.from).toHaveBeenCalledWith('messages');
    expect(db.upsert).toHaveBeenCalledWith({
      ...message, conversation_id: conversation, tool_invocations: undefined,
    }, { onConflict: 'id', ignoreDuplicates: true });
  });

  it('keeps tool results on assistant replies', async () => {
    await expect(saveChatMessage({ ...message, role: 'assistant', content: '', toolInvocations: [{ toolName: 'fixture' }] }, conversation)).resolves.toBe(true);
    expect(db.upsert.mock.calls[0][0]).toMatchObject({ tool_invocations: [{ toolName: 'fixture' }] });
  });

  it('accepts exactly 100 assistant tool invocations but rejects 101 before connecting', async () => {
    const toolInvocations = Array.from({ length: 100 }, () => ({ toolName: 'fixture' }));
    const reply = { ...message, role: 'assistant', content: '', toolInvocations };

    await expect(saveChatMessage({ ...reply, toolInvocations: [...toolInvocations, {}] }, conversation)).resolves.toBe(false);
    expect(db.connect).not.toHaveBeenCalled();

    await expect(saveChatMessage(reply, conversation)).resolves.toBe(true);
    expect(db.upsert.mock.calls[0][0]).toMatchObject({ tool_invocations: toolInvocations });
  });

  it('retries a write with the same row and conflict handling after losing the response', async () => {
    db.upsert.mockRejectedValueOnce(new Error('Connection lost'));

    await expect(saveChatMessage(message, conversation)).resolves.toBe(false);
    await expect(saveChatMessage(message, conversation)).resolves.toBe(true);

    expect(db.upsert).toHaveBeenCalledTimes(2);
    expect(db.upsert.mock.calls[1]).toEqual(db.upsert.mock.calls[0]);
  });

  it.each([['user', 32_000], ['assistant', 64_000]])('enforces the %s content limit of %i characters', async (role, limit) => {
    const content = 'x'.repeat(limit);

    await expect(saveChatMessage({ ...message, role, content: `${content}x` }, conversation)).resolves.toBe(false);
    expect(db.connect).not.toHaveBeenCalled();
    await expect(saveChatMessage({ ...message, role, content }, conversation)).resolves.toBe(true);
  });

  it('rejects invalid inputs before opening a database connection', async () => {
    for (const invalid of [{ ...message, role: 'system' }, { ...message, id: 'bad' },
      { ...message, content: ' ' }]) {
      await expect(saveChatMessage(invalid, conversation)).resolves.toBe(false);
    }
    await expect(saveChatMessage(message, 'not-a-conversation-id')).resolves.toBe(false);
    expect(db.connect).not.toHaveBeenCalled();
  });

  it('reports rejected writes and unavailable services to the caller', async () => {
    db.upsert.mockResolvedValueOnce({ error: { code: '42501' } });
    await expect(saveChatMessage(message, conversation)).resolves.toBe(false);
    db.connect.mockRejectedValueOnce(new Error('Service unavailable'));
    await expect(saveChatMessage(message, conversation)).resolves.toBe(false);
  });
});
