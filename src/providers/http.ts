import { ProviderError, isRetryableStatus } from "../errors.js";

/** POST JSON and return the parsed body, turning HTTP and network failures into ProviderError. */
export async function postJson(
  provider: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err; // the router reports this as a timeout
    throw new ProviderError(`network error: ${(err as Error).message}`, provider, null, true);
  }

  const text = await res.text();
  if (!res.ok) {
    // Keep the provider's message short; never echo request headers (they hold the key).
    throw new ProviderError(
      `HTTP ${res.status}: ${text.slice(0, 300)}`,
      provider,
      res.status,
      isRetryableStatus(res.status),
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError("response was not JSON", provider, res.status, true);
  }
}
