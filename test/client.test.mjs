import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { inspect } from 'node:util';
import { test } from 'node:test';
import { ValidEmail, ValidEmailError } from '@validemail/client';

const KEY = 'secret+key&1';
const good = { State: 'Deliverable', IsValid: true, Score: 95, RetryAfterSeconds: null };
const pending = (seconds) => ({ State: 'Unknown', IsValid: false, Score: 0, RetryAfterSeconds: seconds });

/** Starts a server that gives the answers in order, then repeats the last one. */
async function start(t, answers, options) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push({ url: new URL(req.url, 'http://x'), headers: req.headers });
    const answer = answers[Math.min(calls.length, answers.length) - 1];
    if (answer === 'hang') return;
    const { status = 200, body, headers = {} } = answer;
    res.writeHead(status, headers).end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => (server.closeAllConnections(), server.close()));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { calls, client: new ValidEmail(KEY, { baseUrl, ...options }) };
}

const fails = (promise, expected) =>
  assert.rejects(promise, (error) => {
    assert.ok(error instanceof ValidEmailError);
    for (const [key, value] of Object.entries(expected)) assert.equal(error[key], value, key);
    assert.ok(!inspect(error, { depth: 9 }).includes('secret'), 'the key must not leak');
    return true;
  });

test('verify sends the address and key, and returns the answer', async (t) => {
  const { client, calls } = await start(t, [{ body: good }]);
  assert.deepEqual(await client.verify(' a+tag@example.com '), good);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/');
  assert.equal(calls[0].url.searchParams.get('email'), 'a+tag@example.com');
  assert.equal(calls[0].url.searchParams.get('token'), KEY);
  assert.match(calls[0].headers['user-agent'], /^validemail-node\/\d/);
});

test('verify waits for an unfinished answer and asks again', async (t) => {
  const { client, calls } = await start(t, [{ body: pending(0.05) }, { body: good }]);
  assert.equal((await client.verify('a@example.com')).State, 'Deliverable');
  assert.equal(calls.length, 2);
});

test('verify returns Unknown when the wait would be too long', async (t) => {
  const { client, calls } = await start(t, [{ body: pending(60) }]);
  assert.equal((await client.verify('a@example.com', { maxWaitSeconds: 0 })).State, 'Unknown');
  assert.equal((await client.verify('a@example.com', { maxWaitSeconds: 59 })).State, 'Unknown');
  assert.equal(calls.length, 2);
});

test('the wait limit is a total over all waits', async (t) => {
  const { client, calls } = await start(t, [{ body: pending(0.05) }], { maxWaitSeconds: 0.12 });
  assert.equal((await client.verify('a@example.com')).State, 'Unknown');
  assert.equal(calls.length, 3);
});

test('Unknown without a retry time is final', async (t) => {
  const { client, calls } = await start(t, [{ body: pending(null) }]);
  await client.verify('a@example.com');
  assert.equal(calls.length, 1);
});

test('getBalance returns a number, including 0', async (t) => {
  const { client, calls } = await start(t, [{ body: { balance: 0 } }]);
  assert.equal(await client.getBalance(), 0);
  assert.equal(calls[0].url.pathname, '/balance');
});

test('a rate limit is waited out, or reported when waiting is off', async (t) => {
  const limit = { status: 429, body: { error: 'Rate limit exceeded' }, headers: { 'Retry-After': '1' } };
  const { client, calls } = await start(t, [limit, { body: good }]);
  assert.deepEqual(await client.verify('a@example.com'), good);
  assert.equal(calls.length, 2);
  const second = await start(t, [limit], { maxWaitSeconds: 0 });
  await fails(second.client.verify('a@example.com'), { code: 'rate_limited', status: 429, details: 'Rate limit exceeded' });
});

test('"Please try again" is tried again, at most twice', async (t) => {
  const again = { status: 400, body: '"Please try again"' };
  const { client } = await start(t, [again, { body: good }]);
  assert.deepEqual(await client.verify('a@example.com'), good);
  const second = await start(t, [again]);
  await fails(second.client.verify('a@example.com'), { code: 'api_error', status: 400 });
  assert.equal(second.calls.length, 3);
});

test('each error answer gets its own code', async (t) => {
  const cases = [
    [{ status: 401, body: 'Invalid Api Token' }, { code: 'invalid_api_key', details: 'Invalid Api Token' }],
    [{ status: 401, body: '"Invalid Api Token"' }, { code: 'invalid_api_key', details: 'Invalid Api Token' }],
    [{ status: 200, body: '"hello"' }, { code: 'api_error', status: 200 }],
    [
      { status: 402, body: { error: 'no_credits', message: 'No credits available.', buyUrl: 'https://validemail.net/x' } },
      { code: 'no_credits', details: 'No credits available.', buyUrl: 'https://validemail.net/x' },
    ],
    [{ status: 403, body: 'User is inactive. Please contact support.' }, { code: 'account_inactive' }],
    [{ status: 403, body: '<html>blocked</html>' }, { code: 'api_error', details: undefined }],
    [{ status: 502, body: '<html>bad gateway</html>' }, { code: 'api_error', status: 502, details: undefined }],
    [{ status: 200, body: '<html>hello</html>' }, { code: 'api_error', status: 200 }],
  ];
  for (const [answer, expected] of cases) {
    const { client, calls } = await start(t, [answer]);
    await fails(client.verify('a@example.com'), expected);
    assert.equal(calls.length, 1);
  }
});

test('a redirect is not followed, so the key stays with ValidEmail', async (t) => {
  const { client, calls } = await start(t, [{ status: 302, body: '', headers: { Location: '/elsewhere' } }, { body: good }]);
  await fails(client.verify('a@example.com'), { code: 'network_error' });
  assert.equal(calls.length, 1);
});

test('timeout and unreachable server', async (t) => {
  const { client } = await start(t, ['hang'], { timeoutMs: 80 });
  await fails(client.verify('a@example.com'), { code: 'timeout' });
  const closed = new ValidEmail(KEY, { baseUrl: 'http://127.0.0.1:1' });
  await fails(closed.verify('a@example.com'), { code: 'network_error' });
});

test('an abort signal stops a request and a wait', async (t) => {
  const isAbort = (error) => error.name === 'AbortError';
  for (const answer of ['hang', { body: pending(60) }]) {
    const { client } = await start(t, [answer]);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 80);
    await assert.rejects(client.verify('a@example.com', { signal: controller.signal }), isAbort);
  }
  const { client, calls } = await start(t, [{ body: good }]);
  await assert.rejects(client.verify('a@example.com', { signal: AbortSignal.abort() }), isAbort);
  assert.equal(calls.length, 0);
});

test('bad input is refused before any request', async (t) => {
  for (const key of [undefined, '', '  ']) assert.throws(() => new ValidEmail(key), TypeError);
  assert.throws(() => new ValidEmail(KEY, { maxWaitSeconds: -1 }), TypeError);
  const { client, calls } = await start(t, [{ body: good }]);
  for (const email of [undefined, '', '  ']) await assert.rejects(client.verify(email), TypeError);
  await assert.rejects(client.verify('a@example.com', { maxWaitSeconds: NaN }), TypeError);
  assert.equal(calls.length, 0);
});

test('require and import share the same classes, and the key is not printed', () => {
  const required = createRequire(import.meta.url)('@validemail/client');
  assert.equal(required.ValidEmail, ValidEmail);
  assert.equal(required.ValidEmailError, ValidEmailError);
  assert.ok(!inspect(new ValidEmail(KEY), { depth: 9, showHidden: true }).includes('secret'));
});
