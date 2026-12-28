import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index";
import { type Answer, type Call, fakeNetwork } from "./test-support";

// Settings of the tests' own, so turning the newsletter off in src/newsletter.json fails none of them.
const newsletter = vi.hoisted(() => ({ enabled: true, from: "Bounda <newsletter@example.com>", segment: "the-segment", since: "2027-01-01" }));
vi.mock("../src/newsletter.json", () => ({ default: newsletter }));

const ADDRESS = "https://bounda.dev/api/subscribers";
const ISSUER = "https://token.actions.githubusercontent.com";
const env = {
  ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
  RESEND_API_KEY: "re_test",
  NEWSLETTER_SECRET: "a secret of the tests",
  SIGNUPS: { limit: async () => ({ success: true }) },
};

const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const newKeys = () =>
  crypto.subtle.generateKey({ ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, [
    "sign",
    "verify",
  ]) as Promise<CryptoKeyPair>;

let github: CryptoKeyPair;
let stranger: CryptoKeyPair;
beforeAll(async () => {
  [github, stranger] = await Promise.all([newKeys(), newKeys()]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const part = (value: unknown): string => base64url(new TextEncoder().encode(JSON.stringify(value)));

const ours = () => ({
  iss: ISSUER,
  aud: ADDRESS,
  exp: Math.floor(Date.now() / 1000) + 300,
  repository_owner: "bounda-dev",
});

const token = async (claims: Record<string, unknown>, keys = github, kid = "github"): Promise<string> => {
  const signed = `${part({ alg: "RS256", kid })}.${part(claims)}`;
  const signature = await crypto.subtle.sign(RS256.name, keys.privateKey, new TextEncoder().encode(signed));
  return `${signed}.${base64url(new Uint8Array(signature))}`;
};

const ask = (authorization?: string) =>
  worker.fetch(new Request(ADDRESS, { headers: authorization ? { Authorization: `Bearer ${authorization}` } : {} }), env);

/** GitHub's public keys, and `resend` for the rest. */
const network = async (resend: Answer): Promise<readonly Call[]> => {
  const jwk = { ...((await crypto.subtle.exportKey("jwk", github.publicKey)) as JsonWebKey), kid: "github" };
  return fakeNetwork((call) => (call.url === `${ISSUER}/.well-known/jwks` ? Response.json({ keys: [jwk] }) : resend(call)));
};

const toResend = (calls: readonly Call[]) => calls.filter(({ url }) => url.startsWith("https://api.resend.com/"));

describe("counting the subscribers", () => {
  it("tells a workflow of ours how many there are and how many left, over every page, and no address", async () => {
    const calls = await network(({ url }) =>
      new URL(url).searchParams.get("after") === "b"
        ? Response.json({ data: [{ id: "c", email: "c@example.com", unsubscribed: false }], has_more: false })
        : Response.json({
            data: [
              { id: "a", email: "a@example.com", unsubscribed: false },
              { id: "b", email: "b@example.com", unsubscribed: true },
            ],
            has_more: true,
          }),
    );

    const response = await ask(await token(ours()));

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ subscribed: 2, unsubscribed: 1 });
    expect(toResend(calls).map(({ url }) => new URL(url).pathname)).toEqual(Array(2).fill(`/segments/${newsletter.segment}/contacts`));
  });

  it("gives no figure when Resend does not answer", async () => {
    await network(() => new Response("down", { status: 500 }));

    expect((await ask(await token(ours()))).status).toBe(502);
  });

  it.each<[string, () => Promise<string | undefined>]>([
    ["no token", async () => undefined],
    ["something that is not a token", async () => "a.b.c"],
    ["a workflow of someone else", () => token({ ...ours(), repository_owner: "someone-else" })],
    ["a token for another address", () => token({ ...ours(), aud: "https://example.com" })],
    ["a token of another issuer", () => token({ ...ours(), iss: "https://example.com" })],
    ["an expired token", () => token({ ...ours(), exp: Math.floor(Date.now() / 1000) - 1 })],
    ["a token without an expiry", () => token({ ...ours(), exp: undefined })],
    ["a token signed with another key", () => token(ours(), stranger)],
    ["a token of a key GitHub does not publish", () => token(ours(), github, "unknown")],
    [
      "claims changed after they were signed",
      async () => {
        const [header, , signature] = (await token({ ...ours(), repository_owner: "someone-else" })).split(".");
        return `${header}.${part(ours())}.${signature}`;
      },
    ],
  ])("is not found for %s", async (_, authorization) => {
    const calls = await network(() => Response.json({ data: [] }));

    expect((await ask(await authorization())).status).toBe(404);
    expect(toResend(calls)).toEqual([]);
  });
});
