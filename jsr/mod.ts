/**
 * Client for the [ValidEmail](https://validemail.net) email verification API. It checks
 * whether an email address can receive mail, without sending an email to it.
 *
 * Use it on your server only: in a browser or an app, anyone could read your API key.
 *
 * ```ts
 * import { ValidEmail } from '@validemail/client';
 *
 * const client = new ValidEmail(process.env.VALIDEMAIL_API_KEY!);
 * const result = await client.verify('someone@example.com');
 * console.log(result.State, result.Score);
 * ```
 *
 * @module
 */

/** The API's answer for one address. */
export interface VerificationResult {
  /** The address that was checked. */
  Email: string;
  /**
   * "Unknown" means there is no final answer yet. Do not treat it as a bad address.
   * "INVALID EMAIL FORMAT" is the answer for text that is not an email address.
   */
  State: 'Deliverable' | 'Not Deliverable' | 'Unknown' | 'INVALID EMAIL FORMAT';
  /** False for an unknown address too, so test State first. */
  IsValid: boolean;
  /** 0 to 100. 80 or more is recommended for sending. */
  Score: number;
  /** For example "ACCEPTED EMAIL", "REJECTED EMAIL", "PENDING" or "GREYLISTED". */
  Reason: string;
  /** The part after the "@". */
  Domain: string;
  /** A free provider, such as Gmail. */
  Free: boolean;
  /** A shared inbox, such as info@ or support@. */
  Role: boolean;
  /** A temporary address. */
  Disposable: boolean;
  /** The domain accepts mail for every address. */
  AcceptAll: boolean;
  /** An address with a tag, such as user+tag@example.com. */
  Tag: boolean;
  /** The mail server that takes mail for the domain. */
  MXRecord: string | null;
  /** Set only on an unfinished result: seconds to wait before asking again. */
  RetryAfterSeconds: number | null;
  /** More details, when the API has them. */
  EmailAdditionalInfo: unknown[] | null;
}

/** Settings of a client. */
export interface ValidEmailOptions {
  /** Longest total wait for slow mail servers and rate limits. Default 150; 0 never waits. */
  maxWaitSeconds?: number;
  /** Time limit for one request, in milliseconds. Default 60000. */
  timeoutMs?: number;
  /** For tests. Default https://api.validemail.net */
  baseUrl?: string;
}

/** Settings of one call. */
export interface RequestOptions {
  /** Stops the call, and any waiting. */
  signal?: AbortSignal;
}

/** Settings of one check. */
export interface VerifyOptions extends RequestOptions {
  /** Overrides the client's maxWaitSeconds for this address. */
  maxWaitSeconds?: number;
}

/** Why a call failed. */
export type ValidEmailErrorCode =
  | 'invalid_api_key'
  | 'no_credits'
  | 'account_inactive'
  | 'rate_limited'
  | 'timeout'
  | 'network_error'
  | 'api_error';

const VERSION = '0.1.0';
const DEFAULT_BASE_URL = 'https://api.validemail.net';

type Wait = (seconds: number) => Promise<boolean>;
type Json = Record<string, unknown>;

/** A failed call. The address itself was not judged. */
export class ValidEmailError extends Error {
  /** Why the call failed. */
  readonly code: ValidEmailErrorCode;
  /** HTTP status, when the API answered. */
  readonly status?: number;
  /** The API's own explanation, when it gave one. */
  readonly details?: string;
  /** Checkout link, set on "no_credits" when the API sends one. */
  readonly buyUrl?: string;

  /** Made by the client; you only catch it. */
  constructor(
    message: string,
    { code, status, details, buyUrl }: {
      code: ValidEmailErrorCode;
      status?: number;
      details?: string;
      buyUrl?: string;
    },
  ) {
    super(message);
    this.name = 'ValidEmailError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.buyUrl = buyUrl;
  }
}

/** Calls the ValidEmail API. */
export class ValidEmail {
  // Private, so that logging the client does not print the key.
  #apiKey: string;
  #baseUrl: string;
  #timeoutMs: number;
  #maxWaitSeconds: number;

  /** Takes your API key, from the dashboard at https://validemail.net. */
  constructor(apiKey: string, options: ValidEmailOptions = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new TypeError('An API key is required: new ValidEmail(apiKey)');
    }
    this.#apiKey = apiKey.trim();
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.#timeoutMs = options.timeoutMs ?? 60_000;
    this.#maxWaitSeconds = checkWait(options.maxWaitSeconds ?? 150);
  }

  /** Checks one address. Costs 1 credit; asking again about an unfinished address is free. */
  async verify(email: string, options: VerifyOptions = {}): Promise<VerificationResult> {
    if (typeof email !== 'string' || !email.trim()) {
      throw new TypeError('An email address is required');
    }
    const maxWait = checkWait(options.maxWaitSeconds ?? this.#maxWaitSeconds);
    const wait = createWait(maxWait, options.signal);

    for (;;) {
      const answer = await this.#get('/', { email: email.trim() }, wait, options.signal);
      const result = answer as unknown as VerificationResult;
      const seconds = Number(result.RetryAfterSeconds);
      if (result.State !== 'Unknown' || !(seconds > 0)) return result;
      if (!(await wait(seconds))) return result;
    }
  }

  /** Returns the number of credits left. Free. */
  async getBalance(options: RequestOptions = {}): Promise<number> {
    const wait = createWait(this.#maxWaitSeconds, options.signal);
    const { balance } = await this.#get('/balance', {}, wait, options.signal);
    return balance as number;
  }

  async #get(path: string, query: Record<string, string>, wait: Wait, signal?: AbortSignal): Promise<Json> {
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

  async #send(url: string, signal?: AbortSignal): Promise<{ status: number; headers: Headers; text: string }> {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const controller = new AbortController();
    const abort = () => controller.abort();
    timeout.addEventListener('abort', abort, { once: true });
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': `validemail-jsr/${VERSION}` },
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
        details: (error as { cause?: { code?: string } } | undefined)?.cause?.code,
      });
    } finally {
      timeout.removeEventListener('abort', abort);
      signal?.removeEventListener('abort', abort);
    }
  }
}

function checkWait(seconds: number): number {
  if (typeof seconds !== 'number' || !(seconds >= 0)) {
    throw new TypeError('maxWaitSeconds must be 0 or more');
  }
  return seconds;
}

/** Returns a function that sleeps, or returns false when the wait would go over the total allowed. */
function createWait(maxSeconds: number, signal?: AbortSignal): Wait {
  let waited = 0;
  return async (seconds) => {
    if (waited + seconds > maxSeconds) return false;
    waited += seconds;
    await sleep(seconds * 1000, signal);
    return true;
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseJson(text: string): Json | undefined {
  try {
    const value = JSON.parse(text);
    // Some of the API's plain messages arrive as a JSON string.
    if (typeof value === 'string') return { message: value };
    return typeof value === 'object' && value !== null ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
}

function toError(status: number, body: Json | undefined, text: string): ValidEmailError {
  const answer = String(body?.message ?? body?.error ?? (body ? '' : text)).trim();
  // An HTML error page from a proxy is of no use to the caller.
  const details = answer && !answer.startsWith('<') ? answer.slice(0, 300) : undefined;
  const buyUrl = typeof body?.buyUrl === 'string' ? body.buyUrl : undefined;
  const make = (code: ValidEmailErrorCode, message: string) =>
    new ValidEmailError(message, { code, status, details, buyUrl });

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
