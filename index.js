'use strict';

const { version } = require('./package.json');

const DEFAULT_BASE_URL = 'https://api.validemail.net';

class ValidEmailError extends Error {
  /**
   * @param {string} message
   * @param {{ code: string, status?: number, details?: string, buyUrl?: string }} info
   */
  constructor(message, { code, status, details, buyUrl }) {
    super(message);
    this.name = 'ValidEmailError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.buyUrl = buyUrl;
  }
}

class ValidEmail {
  // Private, so that logging the client does not print the key.
  #apiKey;
  #baseUrl;
  #timeoutMs;
  #maxWaitSeconds;

  constructor(apiKey, options = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new TypeError('An API key is required: new ValidEmail(process.env.VALIDEMAIL_API_KEY)');
    }
    this.#apiKey = apiKey.trim();
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.#timeoutMs = options.timeoutMs ?? 60_000;
    this.#maxWaitSeconds = checkWait(options.maxWaitSeconds ?? 150);
  }

  /** Checks one address. Costs 1 credit; asking again about an unfinished address is free. */
  async verify(email, options = {}) {
    if (typeof email !== 'string' || !email.trim()) {
      throw new TypeError('An email address is required');
    }
    const maxWait = checkWait(options.maxWaitSeconds ?? this.#maxWaitSeconds);
    const wait = createWait(maxWait, options.signal);

    for (;;) {
      const result = await this.#get('/', { email: email.trim() }, wait, options.signal);
      const seconds = Number(result.RetryAfterSeconds);
      if (result.State !== 'Unknown' || !(seconds > 0)) return result;
      if (!(await wait(seconds))) return result;
    }
  }

  /** Returns the number of credits left. Free. */
  async getBalance(options = {}) {
    const wait = createWait(this.#maxWaitSeconds, options.signal);
    const { balance } = await this.#get('/balance', {}, wait, options.signal);
    return balance;
  }

  async #get(path, query, wait, signal) {
    const url = `${this.#baseUrl}${path}?${new URLSearchParams({ ...query, token: this.#apiKey })}`;
    let failures = 0;

    for (;;) {
      signal?.throwIfAborted();
      const { status, headers, text } = await this.#send(url, signal);
      const body = parseJson(text);

      if (status === 200 && body && !('message' in body)) return body;
      if (status === 429 && (await wait(Math.max(Number(headers.get('retry-after')) || 1, 1)))) continue;
      // The API's answer to a passing internal error. Asking again does not use another credit.
      if (status === 400 && /please try again/i.test(text) && ++failures <= 2 && (await wait(1))) continue;
      throw toError(status, body, text);
    }
  }

  async #send(url, signal) {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const controller = new AbortController();
    const abort = () => controller.abort();
    timeout.addEventListener('abort', abort, { once: true });
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': `validemail-node/${version}` },
        // The URL holds the API key, so it must not follow a redirect to another host.
        redirect: 'error',
        signal: controller.signal,
      });
      return { status: response.status, headers: response.headers, text: await response.text() };
    } catch (error) {
      signal?.throwIfAborted();
      if (timeout.aborted) {
        throw new ValidEmailError(`ValidEmail did not answer within ${this.#timeoutMs} ms`, { code: 'timeout' });
      }
      throw new ValidEmailError('Could not reach ValidEmail', {
        code: 'network_error',
        details: error?.cause?.code,
      });
    } finally {
      timeout.removeEventListener('abort', abort);
      signal?.removeEventListener('abort', abort);
    }
  }
}

function checkWait(seconds) {
  if (typeof seconds !== 'number' || !(seconds >= 0)) {
    throw new TypeError('maxWaitSeconds must be 0 or more');
  }
  return seconds;
}

/** Returns a function that sleeps, or returns false when the wait would go over the total allowed. */
function createWait(maxSeconds, signal) {
  let waited = 0;
  return async (seconds) => {
    if (waited + seconds > maxSeconds) return false;
    waited += seconds;
    await sleep(seconds * 1000, signal);
    return true;
  };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    // Some of the API's plain messages arrive as a JSON string.
    if (typeof value === 'string') return { message: value };
    return typeof value === 'object' && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

function toError(status, body, text) {
  const answer = String(body?.message ?? body?.error ?? (body ? '' : text)).trim();
  // An HTML error page from a proxy is of no use to the caller.
  const details = answer && !answer.startsWith('<') ? answer.slice(0, 300) : undefined;
  const make = (code, message) =>
    new ValidEmailError(message, { code, status, details, buyUrl: body?.buyUrl });

  switch (status) {
    case 401:
      return make('invalid_api_key', 'The ValidEmail API key is not valid');
    case 402:
      return make('no_credits', 'Your ValidEmail account has no credits left');
    case 403:
      // A firewall also answers 403, so check that this is the API's own answer.
      if (/inactive/i.test(details ?? '')) {
        return make('account_inactive', 'Your ValidEmail account is not active');
      }
      return make('api_error', 'ValidEmail refused the request (HTTP 403)');
    case 429:
      return make('rate_limited', 'ValidEmail rate limit reached');
    default:
      return make('api_error', `ValidEmail could not answer (HTTP ${status})`);
  }
}

module.exports = { ValidEmail, ValidEmailError };
