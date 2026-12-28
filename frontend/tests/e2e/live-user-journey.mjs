/**
 * Run with a disposable local Supabase instance and the app configured to use
 * that instance. This creates and removes one test user.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';

function localUrl(value, name) {
  if (!value) throw new Error(`${name} is required`);
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)
    || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password) {
    throw new Error(`${name} must point to a loopback HTTP service`);
  }
  return url;
}

const supabaseUrl = localUrl(process.env.E2E_SUPABASE_URL, 'E2E_SUPABASE_URL');
const appUrl = localUrl(process.env.E2E_BASE_URL, 'E2E_BASE_URL');
const key = process.env.E2E_SUPABASE_SERVICE_ROLE_KEY;
if (!key) throw new Error('E2E_SUPABASE_SERVICE_ROLE_KEY is required');

const admin = createClient(supabaseUrl.href, key, {
  auth: { autoRefreshToken: false, persistSession: false },
  global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) },
});

const email = `mcppro-e2e-${randomUUID()}@example.test`;
const password = `LocalTest!-${randomUUID()}`;
const browser = await chromium.launch();
let userId;
try {
  const { data, error } = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
  });
  if (error || !data.user) throw new Error('Could not create the local test user');
  userId = data.user.id;

  const page = await browser.newPage();
  await page.goto(new URL('/signin?next=%2Fchat', appUrl).href);
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/chat\/[a-f0-9-]+$/, { timeout: 30_000 });

  const input = page.locator('textarea').first();
  await input.fill('Reply with exactly one word: PONG');
  const chatResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/chat' && response.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await input.press('Enter');
  expect((await chatResponse).ok()).toBe(true);
  const answer = page.locator('[data-role="assistant"]').getByText(/^PONG[.!]?$/i);
  await expect(answer).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect(answer).toBeVisible({ timeout: 20_000 });
  process.stdout.write('Local sign-in, assistant reply, and reload persistence passed.\n');
} finally {
  try {
    await browser.close();
  } finally {
    if (userId) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw new Error('Could not clean up the local test user');
    }
  }
}
