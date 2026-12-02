// Error codes from the contract and the JSON error body.

export const ERROR_STATUS = {
  "bad-url": 400,
  "bad-body": 400,
  "bad-token": 401,
  blocked: 403,
  "no-history": 403,
  method: 405,
  "too-large": 413,
  "rate-limited": 429,
  misconfigured: 500,
  upstream: 502,
  timeout: 504,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ErrorBody {
  error: ErrorCode;
  message: string;
}

export class ResolverError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  // How many URLs the chain had reached when it failed, for the log line.
  hops = 0;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "ResolverError";
    this.code = code;
    this.status = ERROR_STATUS[code];
  }

  body(): ErrorBody {
    return { error: this.code, message: this.message };
  }
}
