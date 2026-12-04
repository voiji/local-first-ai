/**
 * A cloud provider config whose `fetch` never touches the network.
 *
 * A router built with `providers: { anthropic: 'sk-test' }` sends a real HTTPS
 * request the moment a test calls `doGenerate` or `doStream`. Give the router
 * `offlineAnthropic` instead: the call fails at once, on the same path as a
 * refused connection, and the test needs no network.
 */

/**
 * Rejects at once with the error shape a runtime gives for a failed connection.
 * The AI SDK turns a `TypeError('fetch failed')` that has a `cause` into a
 * retryable `APICallError`, the same class a refused connection produces.
 */
export const offlineFetch: typeof globalThis.fetch = Object.assign(
  (_input: string | URL | Request, _init?: RequestInit): Promise<Response> =>
    Promise.reject(new TypeError('fetch failed', { cause: new Error('offline test provider: no network') })),
  { preconnect: (): void => {} },
);

export const offlineAnthropic = { apiKey: 'sk-test', fetch: offlineFetch };
