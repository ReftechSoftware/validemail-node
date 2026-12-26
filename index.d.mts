export interface VerificationResult {
  Email: string;
  /** "Unknown" means there is no final answer yet. Do not treat it as a bad address. */
  State: 'Deliverable' | 'Not Deliverable' | 'Unknown';
  IsValid: boolean;
  /** 0 to 100. 80 or more is recommended for sending. */
  Score: number;
  /** For example "ACCEPTED EMAIL", "REJECTED EMAIL", "PENDING" or "GREYLISTED". */
  Reason: string;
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
  MXRecord: string | null;
  /** Set only on an unfinished result: seconds to wait before asking again. */
  RetryAfterSeconds: number | null;
  EmailAdditionalInfo: unknown[] | null;
}

export interface ValidEmailOptions {
  /** Longest total wait for slow mail servers and rate limits. Default 150; 0 never waits. */
  maxWaitSeconds?: number;
  /** Time limit for one request, in milliseconds. Default 60000. */
  timeoutMs?: number;
  /** For tests. Default https://api.validemail.net */
  baseUrl?: string;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface VerifyOptions extends RequestOptions {
  /** Overrides the client's maxWaitSeconds for this address. */
  maxWaitSeconds?: number;
}

export type ValidEmailErrorCode =
  | 'invalid_api_key'
  | 'no_credits'
  | 'account_inactive'
  | 'rate_limited'
  | 'timeout'
  | 'network_error'
  | 'api_error';

export class ValidEmailError extends Error {
  private constructor();
  readonly code: ValidEmailErrorCode;
  /** HTTP status, when the API answered. */
  readonly status?: number;
  /** The API's own explanation, when it gave one. */
  readonly details?: string;
  /** Checkout link, set on "no_credits" when the API sends one. */
  readonly buyUrl?: string;
}

export class ValidEmail {
  constructor(apiKey: string, options?: ValidEmailOptions);
  /** Checks one address. Costs 1 credit; asking again about an unfinished address is free. */
  verify(email: string, options?: VerifyOptions): Promise<VerificationResult>;
  /** Returns the number of credits left. Free. */
  getBalance(options?: RequestOptions): Promise<number>;
}
