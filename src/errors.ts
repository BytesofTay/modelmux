/** An error from a provider call. `retryable` says whether trying again (or elsewhere) can help. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** Every target in the route failed. Carries the attempt history for the response body. */
export class AllTargetsFailedError extends Error {
  constructor(readonly attempts: import("./types.js").Attempt[]) {
    super("All targets failed");
    this.name = "AllTargetsFailedError";
  }
}

/** 408, 409, 429 and 5xx are worth retrying; other 4xx (bad key, bad request) are not. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}
