/**
 * An Anthropic Messages endpoint in memory, for a router built with
 * `providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch } }`.
 *
 * A request for a model listed in `failing` gets a 500. Any other request
 * gets a valid one-block answer. A test adds and removes model names in
 * `failing` to put one model in its health cooldown and leave the others
 * alone, which `offlineAnthropic` cannot do: it fails every model.
 *
 * Model names are the part of the id after `anthropic/`.
 */
export function anthropicEndpoint(): {
  readonly fetch: typeof globalThis.fetch;
  readonly failing: Set<string>;
} {
  const failing = new Set<string>();
  const fetch: typeof globalThis.fetch = Object.assign(
    (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      const model =
        typeof body === 'object' && body !== null && 'model' in body && typeof body.model === 'string'
          ? body.model
          : '';
      if (failing.has(model)) return Promise.resolve(new Response('{}', { status: 500 }));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model,
            content: [{ type: 'text', text: `answer from ${model}` }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    },
    { preconnect: (): void => {} },
  );
  return { fetch, failing };
}
