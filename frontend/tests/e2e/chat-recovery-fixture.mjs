// Browser integration with loopback Auth, PostgREST, and provider fixtures.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { platform, release } from 'node:os';
import { expect } from '@playwright/test';
import { chromium } from 'playwright';

const demo = process.argv.includes('--serve') || process.argv.includes('--verify-demo');
const app = `http://127.0.0.1:${demo ? 3194 : 3192}`;
const password = 'Example-fixture-password';
const user = { id: '10000000-0000-4000-8000-000000000001', aud: 'authenticated',
  role: 'authenticated', email: 'fixture@example.test', app_metadata: {}, user_metadata: {} };
const conversation = { id: '20000000-0000-4000-8000-000000000001', user_id: user.id,
  title: 'Recovery fixture', updated_at: new Date().toISOString() };
const expires_at = Math.floor(Date.now() / 1_000) + 3600;
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const access_token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user.id, exp: expires_at })}.fixture`;
const session = { access_token, expires_at, expires_in: 3600, token_type: 'bearer', refresh_token: 'fixture', user };
const messages = new Map();
const savedAttempts = [];
const unexpected = [];
let failUserWrite = !demo;
let failAssistantWrite = !demo;
let fixtureAdmin = false;
let failSettingsWrite = true;
let generations = 0;
let settingsRow = { value: { api_keys: { openai: 'fixture-provider-secret' }, default_model: 'gpt-4o-mini',
  routing: { enabled: false, api_key: 'fixture-router-secret' } } };

async function readFixtureBody(request) {
  const parts = [];
  for await (const part of request) parts.push(part);
  return JSON.parse(Buffer.concat(parts).toString());
}

const fixture = createServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', app);
  response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] || '*');
  response.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  const url = new URL(request.url, 'http://127.0.0.1');
  const json = (value, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
  if (url.pathname === '/provider/v1/chat/completions' && request.method === 'POST') {
    assert.equal(request.headers.authorization, 'Bearer fixture-provider-secret');
    const requestBody = await readFixtureBody(request);
    assert.equal(requestBody.model, 'gpt-4o-mini');
    assert.equal(requestBody.stream, true);
    const prompt = requestBody.messages.at(-1)?.content;
    if (!demo) assert.match(prompt, /^(Hello fixture|Benchmark fixture [1-5])$/);
    generations++;
    if (!demo && generations === 1) return json({ error: { message: 'Synthetic provider error' } }, 400);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (choices, usage) => response.write(`data: ${JSON.stringify({
      id: `fixture-${generations}`, object: 'chat.completion.chunk', created: 0,
      model: requestBody.model, choices, usage,
    })}\n\n`);
    const text = demo ? 'Local demo reply. No live model was called.' :
      prompt === 'Hello fixture' ? 'PONG' : `PONG ${prompt.at(-1)}`;
    send([{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }]);
    send([{ index: 0, delta: {}, finish_reason: 'stop' }], { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
    response.end('data: [DONE]\n\n');
    return;
  }
  if (url.pathname === '/auth/v1/token' && request.method === 'POST') {
    const body = await readFixtureBody(request);
    if (body.email === user.email && body.password === password) return json(session);
    return json({ error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400);
  }
  if (demo && url.pathname === '/auth/v1/logout' && request.method === 'POST') {
    response.writeHead(204).end();
    return;
  }
  if (url.pathname === '/auth/v1/user') {
    return request.headers.authorization === `Bearer ${access_token}`
      ? json({ ...user, app_metadata: fixtureAdmin ? { role: 'admin' } : {} })
      : json({ message: 'Fixture session required' }, 401);
  }
  if (url.pathname === '/rest/v1/conversations') {
    return json(request.headers.accept?.includes('vnd.pgrst.object') ? conversation : [conversation]);
  }
  if (url.pathname === '/rest/v1/messages') {
    if (request.method === 'GET') return json([...messages.values()]);
    if (request.method === 'POST') {
      const row = await readFixtureBody(request);
      savedAttempts.push(row);
      assert.equal(row.conversation_id, conversation.id);
      // Simulate the write committing but the acknowledgement being lost.
      if (!messages.has(row.id)) messages.set(row.id, { ...row, created_at: new Date().toISOString() });
      if (row.role === 'user' && failUserWrite) {
        failUserWrite = false;
        return json({ message: 'Fixture lost the acknowledgement' }, 503);
      }
      if (row.role === 'assistant' && failAssistantWrite) {
        failAssistantWrite = false;
        return json({ message: 'Fixture lost the acknowledgement' }, 503);
      }
      response.writeHead(201).end();
      return;
    }
  }
  if (url.pathname === '/rest/v1/app_system_settings') {
    if (request.method === 'GET') {
      return json(request.headers.accept?.includes('vnd.pgrst.object') ? settingsRow : [settingsRow]);
    }
    if (request.method === 'POST') {
      if (failSettingsWrite) return json({ message: 'Fixture rejected the settings write' }, 503);
      settingsRow = await readFixtureBody(request);
      response.writeHead(201).end();
      return;
    }
  }
  if (url.pathname === '/rest/v1/mcppro_requests' && request.method === 'POST') {
    await readFixtureBody(request);
    response.writeHead(201).end();
    return;
  }
  if (['/rest/v1/admin_users', '/rest/v1/user_documents'].includes(url.pathname)) {
    return json([]);
  }
  unexpected.push(`${request.method} ${url.pathname}`);
  return json({ message: 'Unexpected fixture route' }, 404);
});

let browser;
const verifyDemo = process.argv.includes('--verify-demo');
try {
  if (!verifyDemo) {
    await new Promise((resolve, reject) => {
      fixture.once('error', reject);
      fixture.listen(3193, '127.0.0.1', resolve);
    });
  }
  if (process.argv.includes('--serve')) {
    process.stdout.write(`Demo services ready for ${app}\n`);
    await new Promise((resolve) => process.once('SIGINT', resolve));
  } else {
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route('**/api/rag/status', (route) => route.fulfill({ status: 503 }));
  await page.goto(`${app}/signin?next=%2Fchat`);
  await page.getByLabel(/email/i).fill(user.email);
  if (verifyDemo) {
    await page.locator('input[type="password"]').fill('deliberately-wrong');
    await page.locator('button[type="submit"]').click();
    await expect(page.getByText('Invalid login credentials', { exact: true })).toBeVisible();
    const authEndpoint = 'http://127.0.0.1:3193/auth/v1/token**';
    await page.route(authEndpoint, (route) => route.abort());
    await page.locator('input[type="password"]').fill(password);
    await page.locator('button[type="submit"]').click();
    await expect(page.getByText('Could not reach the sign-in service.', { exact: false })).toBeVisible();
    await page.unroute(authEndpoint);
  }
  await page.locator('input[type="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(`${app}/chat/${conversation.id}`);

  const composer = page.getByRole('textbox', { name: 'Message' });
  if (verifyDemo) {
    await expect(page.getByText('Local demo: replies are scripted.', { exact: false })).toBeVisible();
    await expect(page.getByText('Local demo (scripted)', { exact: true })).toBeVisible();
    await composer.fill('Hello demo');
    await composer.press('Enter');
    const reply = page.locator('[data-role="assistant"]').getByText('Local demo reply. No live model was called.').last();
    await expect(reply).toBeVisible();
    await expect(composer).toBeEnabled();
    await page.reload();
    await expect(reply).toBeVisible();
    await page.goto(app);
    for (const width of [650, 320, 1280]) {
      await page.setViewportSize({ width, height: 440 });
      await page.getByRole('button', { name: 'Account menu' }).click();
      await page.getByRole('button', { name: 'Account', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Account' });
      const email = dialog.getByText(user.email, { exact: true });
      await expect(email).toBeVisible();
      await email.evaluate((element) => { element.textContent = `${'a'.repeat(64)}@${'b'.repeat(45)}.example.test`; });
      await expect.poll(() => dialog.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return Math.max(0, -rect.left, rect.right - window.innerWidth, element.scrollWidth - element.clientWidth);
      }), { message: `Account dialog overflow at ${width}px` }).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await page.keyboard.press('Escape');
    }
    process.stdout.write('Demo Chromium sign-in, chat reload, and account dialog at 320, 650, and 1280 px passed.\n');
  } else {
  await composer.fill('Hello fixture');
  await composer.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Your draft is still here' })).toBeVisible();
  await expect(composer).toHaveValue('Hello fixture');
  assert.equal(generations, 0);
  const failedReply = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/chat');
  await composer.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Your message was saved' })).toBeVisible();
  const failedStream = await (await failedReply).text();
  assert.match(failedStream, /could not complete the reply/);
  assert.doesNotMatch(failedStream, /Synthetic provider error|fixture-provider-secret/);
  await page.getByRole('button', { name: 'Retry reply' }).click();
  const answer = page.locator('[data-role="assistant"]').getByText('PONG', { exact: true });
  await expect(answer).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'could not be saved' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry save' }).click();
  await expect(page.getByRole('button', { name: 'Retry save' })).toHaveCount(0);
  await expect(composer).toBeEnabled();
  await page.reload();
  await expect(answer).toBeVisible();
  assert.equal(generations, 2);
  assert.deepEqual(savedAttempts.map((row) => row.role), ['user', 'user', 'assistant', 'assistant']);
  assert.equal(messages.size, 2);

  const samples = [];
  for (let index = 1; index <= 5; index++) {
    await composer.fill(`Benchmark fixture ${index}`);
    const started = performance.now();
    await composer.press('Enter');
    await expect(page.locator('[data-role="assistant"]').getByText(`PONG ${index}`, { exact: true })).toBeVisible();
    const visibleMs = performance.now() - started;
    await expect(composer).toBeEnabled();
    assert.equal(messages.size, 2 + index * 2);
    samples.push({ visibleMs: Math.round(visibleMs), durableMs: Math.round(performance.now() - started) });
  }
  assert.equal(generations, 7);

  const settingsEndpoint = `${app}/api/admin/settings`;
  assert.equal((await page.request.get(settingsEndpoint)).status(), 403);
  fixtureAdmin = true;
  const settingsResponse = await page.request.get(settingsEndpoint);
  assert.equal(settingsResponse.status(), 200);
  assert.equal(settingsResponse.headers()['cache-control'], 'no-store');
  const publicSettings = (await settingsResponse.json()).settings;
  assert.equal(publicSettings.api_keys.openai, '***');
  assert.equal(publicSettings.routing.api_key, '***');
  const rejected = await page.request.post(settingsEndpoint, { data: { features: { allow_user_uploads: false } } });
  assert.equal(rejected.status(), 503);
  failSettingsWrite = false;
  const saved = await page.request.post(settingsEndpoint, { data: {
    api_keys: { openai: '***' }, routing: { api_key: '***' }, features: { allow_user_uploads: false },
  } });
  assert.equal(saved.status(), 200);
  const savedSettings = (await saved.json()).settings;
  assert.equal(savedSettings.api_keys.openai, '***');
  assert.equal(savedSettings.routing.api_key, '***');
  assert.equal(settingsRow.value.api_keys.openai, 'fixture-provider-secret');
  assert.equal(settingsRow.value.routing.api_key, 'fixture-router-secret');
  assert.equal(settingsRow.value.features.allow_user_uploads, false);
  assert.deepEqual(unexpected, []);
  const median = (key) => samples.map((sample) => sample[key]).sort((a, b) => a - b)[2];
  const report = { scope: 'Browser through production Next.js; fixture database and scripted loopback provider',
    node: process.version, chromium: browser.version(), platform: `${platform()} ${release()}`,
    medianVisibleMs: median('visibleMs'), medianDurableMs: median('durableMs'), samples };
  if (process.env.MCPPRO_BROWSER_REPORT) {
    await writeFile(process.env.MCPPRO_BROWSER_REPORT, `${JSON.stringify(report, null, 2)}\n`);
  }
  process.stdout.write(`Browser recovery and admin settings fixture passed. ${JSON.stringify(report)}\n`);
  }
  }
} finally {
  await browser?.close();
  if (fixture.listening) await new Promise((resolve) => fixture.close(resolve));
}
