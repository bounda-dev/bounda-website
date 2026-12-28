import { vi } from "vitest";

export interface Call {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: unknown;
}

export type Answer = (call: Call) => Response | undefined;

/** Stands in for every server the Worker calls, and records what it was asked. No test reaches the network. */
export const fakeNetwork = (answer: Answer): readonly Call[] => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const text = await request.text();
    const call: Call = { method: request.method, url: request.url, headers: request.headers, body: text ? JSON.parse(text) : undefined };
    calls.push(call);
    const response = answer(call);
    if (!response) throw new Error(`nothing answers ${call.method} ${call.url}`);
    return response;
  });
  return calls;
};
