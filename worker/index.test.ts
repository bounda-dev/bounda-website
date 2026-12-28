/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as bindings } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "./index";
import { type Answer, type Call, fakeNetwork } from "./test-support";

// Settings of the tests' own, so turning the newsletter off in src/newsletter.json fails none of them.
const newsletter = vi.hoisted(() => ({ enabled: true, from: "Bounda <newsletter@example.com>", segment: "the-segment", since: "2027-01-01" }));
vi.mock("../src/newsletter.json", () => ({ default: newsletter }));

const SITE = "https://bounda.dev";
const NOW = new Date("2027-01-10T12:00:00Z");
const HOUR = 60 * 60 * 1000;

// The confirmation page as far as the Worker cares: the form its button posts.
const CONFIRM_PAGE = '<form action="/api/confirm" method="post"><input type="hidden" name="t" value=""></form>';

const env = {
  ASSETS: {
    fetch: async (request: Request | URL) => {
      const { pathname } = new URL(request instanceof URL ? request : request.url);
      return pathname === "/newsletter/confirm/" ? new Response(CONFIRM_PAGE) : new Response("Not found", { status: 404 });
    },
  },
  RESEND_API_KEY: "re_test",
  NEWSLETTER_SECRET: "a secret of the tests",
  SIGNUPS: { limit: async () => ({ success: true }) },
};

const accepts: Answer = () => Response.json({ id: "1" });
const refuses: Answer = () => Response.json({ message: "no" }, { status: 422 });

const post = (path: string, fields: Record<string, string>, settings: Parameters<typeof worker.fetch>[1] = env) =>
  worker.fetch(new Request(`${SITE}${path}`, { method: "POST", body: new URLSearchParams(fields) }), settings);
const get = (path: string) => worker.fetch(new Request(`${SITE}${path}`), env);

const landing = (response: Response) => {
  expect(response.status).toBe(303);
  return response.headers.get("Location")?.replace(SITE, "");
};

interface Email {
  readonly from: string;
  readonly to: readonly string[];
  readonly text: string;
  readonly html: string;
}

const linkIn = ({ body }: Call): URL => new URL((body as Email).text.match(/https:\S+/)?.[0] ?? "");

/** Signs up, and hands back the token of the link in the email. */
const tokenFor = async (email: string, settings = env): Promise<string> => {
  const calls = fakeNetwork(accepts);
  await post("/api/subscribe", { email }, settings);
  return linkIn(calls[0] as Call).searchParams.get("t") ?? "";
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  newsletter.enabled = true;
});

describe("signing up", () => {
  it("mails a link to confirm to that address, and stores nothing", async () => {
    const calls = fakeNetwork(accepts);

    const response = await post("/api/subscribe", { email: "  Ana@Example.com ", website: "" });

    expect(landing(response)).toBe("/newsletter/check/");
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual(["POST https://api.resend.com/emails"]);
    const [call] = calls as [Call];
    expect(call.headers.get("Authorization")).toBe("Bearer re_test");
    const email = call.body as Email;
    expect(email).toMatchObject({ from: newsletter.from, to: ["ana@example.com"] });
    const link = linkIn(call);
    expect(`${link.origin}${link.pathname}`).toBe(`${SITE}/api/confirm`);
    expect(email.html).toContain(`href="${link.href}"`);
  });

  it.each(["", "ana", "ana@example", "ana maria@example.com", "ana@one@example.com", `${"a".repeat(250)}@example.com`])(
    "sends nothing to %j, which is no address",
    async (email) => {
      const calls = fakeNetwork(accepts);

      expect(landing(await post("/api/subscribe", { email }))).toBe("/newsletter/invalid/");
      expect(calls).toEqual([]);
    },
  );

  it("sends nothing when the field hidden from people is filled in, and does not tell", async () => {
    const calls = fakeNetwork(accepts);

    expect(landing(await post("/api/subscribe", { email: "ana@example.com", website: "https://spam.example" }))).toBe("/newsletter/check/");
    expect(calls).toEqual([]);
  });

  it("reads a body that is not a form as an empty one", async () => {
    const calls = fakeNetwork(accepts);
    const request = new Request(`${SITE}/api/subscribe`, { method: "POST", body: '{"email":"ana@example.com"}' });

    expect(landing(await worker.fetch(request, env))).toBe("/newsletter/invalid/");
    expect(calls).toEqual([]);
  });

  it("sends whoever asks twice in a day to the inbox, where the first email is", async () => {
    const seen = new Map<string | null, string>();
    // Resend's rule: the same key with another body is refused.
    fakeNetwork(({ headers, body }) => {
      const key = headers.get("Idempotency-Key");
      const text = JSON.stringify(body);
      if (seen.has(key) && seen.get(key) !== text) return Response.json({ name: "invalid_idempotent_request" }, { status: 409 });
      seen.set(key, text);
      return Response.json({ id: "1" });
    });

    expect(landing(await post("/api/subscribe", { email: "ana@example.com" }))).toBe("/newsletter/check/");
    vi.setSystemTime(NOW.getTime() + HOUR);
    expect(landing(await post("/api/subscribe", { email: "ana@example.com" }))).toBe("/newsletter/check/");
    expect(seen.size).toBe(1);
  });

  it("sends nothing for a client that has asked too often", async () => {
    const calls = fakeNetwork(accepts);
    const counted: string[] = [];
    const limited = { ...env, SIGNUPS: { limit: async ({ key }: { readonly key: string }) => (counted.push(key), { success: false }) } };
    const from = (ip: string) =>
      worker.fetch(
        new Request(`${SITE}/api/subscribe`, { method: "POST", headers: { "CF-Connecting-IP": ip }, body: new URLSearchParams({ email: "ana@example.com" }) }),
        limited,
      );

    for (const ip of ["203.0.113.7", "2001:db8:1:2:3:4:5:6", "2001:db8:1:2::9", "2001:db8::9"]) {
      expect(landing(await from(ip))).toBe("/newsletter/failed/");
    }
    expect(counted).toEqual(["203.0.113.7", "2001:db8:1:2", "2001:db8:1:2", "2001:db8:0:0"]);
    expect(calls).toEqual([]);
  });

  it("counts against the limit set in wrangler.jsonc", async () => {
    const { SIGNUPS } = bindings as unknown as Parameters<typeof worker.fetch>[1];
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push((await SIGNUPS.limit({ key: "a client" })).success);
    expect(answers).toEqual([true, true, true, false]);
  });

  it("says so when the email cannot be sent", async () => {
    fakeNetwork(refuses);

    expect(landing(await post("/api/subscribe", { email: "ana@example.com" }))).toBe("/newsletter/failed/");
  });
});

describe("confirming", () => {
  it("opening the link subscribes nobody: it shows a button that carries the token", async () => {
    const token = await tokenFor("ana@example.com");
    const calls = fakeNetwork(accepts);

    const response = await get(`/api/confirm?t=${token}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toContain(`name="t" value="${token}"`);
    expect(calls).toEqual([]);
  });

  it("the button adds the address to the list the posts are sent to", async () => {
    const token = await tokenFor("ana@example.com");
    const calls = fakeNetwork(accepts);

    expect(landing(await post("/api/confirm", { t: token }))).toBe("/newsletter/confirmed/");
    expect(calls).toMatchObject([
      {
        method: "POST",
        url: "https://api.resend.com/contacts",
        body: { email: "ana@example.com", unsubscribed: false, segments: [{ id: newsletter.segment }] },
      },
      { method: "PATCH", body: { unsubscribed: false } },
      { method: "POST", url: `https://api.resend.com/contacts/ana%40example.com/segments/${newsletter.segment}` },
    ]);
  });

  it.each<[string, Answer]>([
    ["refuses to create", refuses],
    ["says it created and leaves as it was", accepts],
  ])("subscribes again an address Resend %s, and puts it back on the list", async (_, create) => {
    const token = await tokenFor("ana+blog@example.com");
    const calls = fakeNetwork((call) => (call.url.endsWith("/contacts") ? create(call) : accepts(call)));

    expect(landing(await post("/api/confirm", { t: token }))).toBe("/newsletter/confirmed/");
    const contact = "https://api.resend.com/contacts/ana%2Bblog%40example.com";
    expect(calls.slice(1)).toMatchObject([
      { method: "PATCH", url: contact, body: { unsubscribed: false } },
      { method: "POST", url: `${contact}/segments/${newsletter.segment}` },
    ]);
  });

  it("never says someone is subscribed when Resend refused", async () => {
    const token = await tokenFor("ana@example.com");
    fakeNetwork(refuses);

    expect(landing(await post("/api/confirm", { t: token }))).toBe("/newsletter/failed/");
  });

  it("takes the link until it expires, 48 hours later", async () => {
    const token = await tokenFor("ana@example.com");
    const calls = fakeNetwork(accepts);

    vi.setSystemTime(NOW.getTime() + 48 * HOUR - 1);
    expect(landing(await post("/api/confirm", { t: token }))).toBe("/newsletter/confirmed/");
    const confirmed = calls.length;

    vi.setSystemTime(NOW.getTime() + 48 * HOUR);
    expect(landing(await post("/api/confirm", { t: token }))).toBe("/newsletter/expired/");
    expect(landing(await get(`/api/confirm?t=${token}`))).toBe("/newsletter/expired/");
    expect(calls).toHaveLength(confirmed);
  });

  it("subscribes nobody with a token the Worker did not sign", async () => {
    const [payload, signature] = (await tokenFor("ana@example.com")).split(".") as [string, string];
    const [otherPayload] = (await tokenFor("eva@example.com")).split(".") as [string];
    const otherSecret = await tokenFor("ana@example.com", { ...env, NEWSLETTER_SECRET: "another secret" });
    const calls = fakeNetwork(accepts);

    for (const t of [`${otherPayload}.${signature}`, otherSecret, payload, `${payload}.`, `.${signature}`, `${payload}.%%`, "", "garbage"]) {
      expect(landing(await post("/api/confirm", { t })), t).toBe("/newsletter/expired/");
      expect(landing(await get(`/api/confirm?t=${encodeURIComponent(t)}`)), t).toBe("/newsletter/expired/");
    }
    expect(calls).toEqual([]);
  });

  it("reads a body that is not a form as a link without a token", async () => {
    fakeNetwork(accepts);

    expect(landing(await worker.fetch(new Request(`${SITE}/api/confirm`, { method: "POST" }), env))).toBe("/newsletter/expired/");
  });
});

describe("any other request", () => {
  it.each(["/api/subscribe", "/api/subscribers", "/api/", "/api/contacts"])("GET %s is not found", async (path) => {
    const calls = fakeNetwork(accepts);

    expect((await get(path)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("nothing answers while the newsletter is off", async () => {
    newsletter.enabled = false;
    const calls = fakeNetwork(accepts);

    expect((await post("/api/subscribe", { email: "ana@example.com" })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each(["RESEND_API_KEY", "NEWSLETTER_SECRET"] as const)("nothing answers without %s", async (secret) => {
    const calls = fakeNetwork(accepts);

    const response = await post("/api/subscribe", { email: "ana@example.com" }, { ...env, [secret]: undefined });

    expect(response.status).toBe(404);
    expect(calls).toEqual([]);
  });
});
