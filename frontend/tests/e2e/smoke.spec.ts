import { expect, test } from '@playwright/test';

test.describe('public pages', () => {
  test('mobile sign-in fits the viewport and supports keyboard focus', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/signin?next=%2Fchat');
    const email = page.getByRole('textbox', { name: /email/i });
    await expect(email).toBeVisible();
    await email.focus();
    await expect(email).toBeFocused();
    await expect(page.getByRole('link', { name: /register/i })).toHaveAttribute('href', /next=.*chat/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('landing page renders', async ({ page }) => {
    const res = await page.goto('/');
    expect(res?.status()).toBeLessThan(400);
    await expect(page.locator('body')).not.toBeEmpty();
  });

  test('about page describes MCPPro and sends security headers', async ({ page }) => {
    const response = await page.goto('/about');
    await expect(page.getByRole('heading', { name: 'About MCPPro' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open chat' })).toHaveAttribute('href', '/chat');
    expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(response?.headers()['x-content-type-options']).toBe('nosniff');
    expect(response?.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  test('signin page renders the auth form', async ({ page }) => {
    const res = await page.goto('/signin');
    expect(res?.status()).toBeLessThan(400);
    await expect(page.locator('form')).toBeVisible();
  });

  test('register page renders', async ({ page }) => {
    const res = await page.goto('/register');
    expect(res?.status()).toBeLessThan(400);
  });

  test('registration preserves the destination and shows email confirmation', async ({ page }) => {
    await page.route('**/api/auth/signup', async (route) => {
      expect(route.request().postDataJSON()).toMatchObject({
        email: 'reader@example.test', next: '/chat?tab=files',
      });
      await route.fulfill({ json: { success: true, signedIn: false } });
    });
    await page.goto('/register?next=%2Fchat%3Ftab%3Dfiles');
    await page.getByLabel('Email address').fill('reader@example.test');
    await page.getByLabel('Password', { exact: true }).fill('fixture-password');
    await page.getByLabel('Confirm password').fill('a-different-password');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Passwords do not match' })).toBeVisible();
    await page.getByLabel('Confirm password').fill('fixture-password');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Check your email' })).toBeVisible();
    await expect(page.getByLabel('Verification code')).toBeVisible();
    expect(new URL(page.url()).searchParams.has('email')).toBe(false);
  });
});

test.describe('route protection', () => {
  test('unauthenticated /chat redirects to /signin', async ({ page }) => {
    await page.goto('/chat');
    await expect(page).toHaveURL(/\/signin/);
  });

  test('unauthenticated /dashboard redirects to /signin', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/signin/);
  });
});

test.describe('API surface', () => {
  test('document deletion requires authentication on both surfaces', async ({ request }) => {
    const id = '00000000-0000-4000-8000-000000000001';
    for (const path of ['/api/rag/upload', '/api/admin/documents']) {
      const response = await request.delete(`${path}?id=${id}`);
      expect(response.status()).toBe(401);
    }
  });

  test('document upload requires authentication before processing the file', async ({ request }) => {
    for (const path of ['/api/rag/upload', '/api/admin/documents']) {
      const response = await request.post(path, {
        multipart: { file: { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('fixture') } },
      });
      expect(response.status()).toBe(401);
    }
  });

  test('GET /api/models returns catalog with metadata', async ({ request }) => {
    const res = await request.get('/api/models');
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.models)).toBe(true);
    expect(body.models.length).toBeGreaterThan(0);
    for (const key of ['defaultModel', 'providers']) {
      expect(body).toHaveProperty(key);
    }
    const m = body.models[0];
    for (const key of ['id', 'label', 'provider', 'capabilities']) {
      expect(m).toHaveProperty(key);
    }
  });

  test('POST /api/mcppro-agent/run rejects unauthenticated requests', async ({
    request,
  }) => {
    const res = await request.post('/api/mcppro-agent/run', {
      data: { url: 'https://example.com/a.pdf', questions: ['q?'] },
    });
    expect(res.status()).toBe(401);
  });

  test('POST /api/chat rejects unauthenticated requests', async ({ request }) => {
    const res = await request.post('/api/chat', {
      data: { messages: [{ role: 'user', content: 'hi' }] },
    });
    expect(res.status()).toBe(401);
  });

  test('GET /api/rag/status rejects unauthenticated requests', async ({
    request,
  }) => {
    const res = await request.get('/api/rag/status');
    expect(res.status()).toBe(401);
  });

  test('MCP control-plane mutations reject unauthenticated requests', async ({
    request,
  }) => {
    const update = await request.post('/api/mcp/servers', {
      data: { name: 'rag', enabled: false },
    });
    const remove = await request.delete('/api/mcp/servers?name=rag');
    const probe = await request.post('/api/mcp/test', {
      data: { serverName: 'rag' },
    });
    const call = await request.post('/api/mcp/call', {
      data: { serverName: 'rag', toolName: 'retrieve_context', args: { questions: ['test'] } },
    });

    expect(update.status()).toBe(401);
    expect(remove.status()).toBe(401);
    expect(probe.status()).toBe(401);
    expect(call.status()).toBe(401);
  });
});
