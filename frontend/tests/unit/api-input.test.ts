import { describe, expect, it } from 'vitest';
import { readJsonBody } from '@/lib/api/input';

describe('readJsonBody', () => {
  it('parses bounded application/json bodies', async () => {
    const request = new Request('http://localhost/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ok: true }),
    });
    await expect(readJsonBody(request, 64)).resolves.toEqual({ ok: true });
  });

  it('rejects a streaming body after the byte limit', async () => {
    const request = new Request('http://localhost/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: 'x'.repeat(100) }),
    });
    await expect(readJsonBody(request, 32)).rejects.toMatchObject({ status: 413 });
  });

  it('rejects non-JSON content types', async () => {
    const request = new Request('http://localhost/test', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    await expect(readJsonBody(request)).rejects.toMatchObject({ status: 415 });
  });
});

