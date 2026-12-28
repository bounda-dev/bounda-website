import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { getRssString } from "@astrojs/rss";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Runs the scripts as the workflow does, against a feed and a Resend that live in this file.

interface Post {
  readonly title: string;
  readonly slug: string;
  readonly date: Date;
  readonly content: string;
}

interface Broadcast {
  readonly name: string;
  readonly subject: string;
  readonly from: string;
  readonly segment_id: string;
  readonly send: boolean;
  readonly html: string;
}

const config = { enabled: true, from: "Bounda <newsletter@example.com>", segment: "the-segment", since: "2027-01-01" };

const DAY = 24 * 60 * 60 * 1000;
const since = new Date(config.since).getTime();
const address = (slug: string) => `https://bounda.dev/blog/${slug}/`;
/** What the site serves at a post's email.html. */
const emailOf = (slug: string) => `<h1>${slug}</h1><a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a>`;
/** What the broadcast of a post is named, by which the script knows it was sent. */
const nameOf = (slug: string, day: number) => `${new Date(since + day * DAY).toISOString().slice(0, 10)} ${address(slug)}`;
const post = (slug: string, day: number, more: Partial<Post> = {}): Post => ({
  slug,
  title: `The post ${slug}`,
  date: new Date(since + day * DAY),
  content: `<p>The text of ${slug}</p>`,
  ...more,
});

let posts: readonly Post[];
/** The names Resend holds, a page each two. */
let names: string[];
let sent: Broadcast[];
let feedStatus: number;
/** What is served in place of an email. */
let instead: { readonly status: number; readonly text: string } | undefined;
let mailed: { readonly to: readonly string[]; readonly subject: string; readonly html: string }[];
let refused: string | undefined;
/** Who is in the segment, a page each two. */
let contacts: { readonly id: string; readonly email: string; readonly unsubscribed: boolean }[];
let unexpected: string[];

const PAGE = 2;

const answer = async (method: string, address: string, body: string): Promise<{ status: number; text: string }> => {
  const url = new URL(address);
  if (address === "https://bounda.dev/blog/rss.xml") {
    // The library the site writes its feed with, so an upgrade that writes it otherwise shows here.
    const text = await getRssString({
      title: "Bounda blog",
      description: "The blog",
      site: "https://bounda.dev",
      items: posts.map(({ title, slug, date, content }) => ({ title, link: `/blog/${slug}/`, pubDate: date, content })),
    });
    return { status: feedStatus, text };
  }
  if (url.origin === "https://api.resend.com" && url.pathname === "/broadcasts") {
    if (method === "GET") {
      const start = Number(url.searchParams.get("after") ?? -1) + 1;
      const data = names.slice(start, start + PAGE).map((name, index) => ({ id: String(start + index), name }));
      return { status: 200, text: JSON.stringify({ data, has_more: start + PAGE < names.length }) };
    }
    const broadcast = JSON.parse(body) as Broadcast;
    if (broadcast.name === refused) return { status: 500, text: "down" };
    sent.push(broadcast);
    names.push(broadcast.name);
    return { status: 200, text: '{"id":"1"}' };
  }
  if (url.origin === "https://api.resend.com" && method === "GET" && url.pathname === `/segments/${config.segment}/contacts`) {
    const start = contacts.findIndex(({ id }) => id === url.searchParams.get("after")) + 1;
    return { status: 200, text: JSON.stringify({ data: contacts.slice(start, start + PAGE), has_more: start + PAGE < contacts.length }) };
  }
  if (url.origin === "https://api.resend.com" && method === "DELETE" && url.pathname.startsWith("/contacts/")) {
    const id = url.pathname.slice("/contacts/".length);
    if (id === refused) return { status: 500, text: "down" };
    contacts = contacts.filter((contact) => contact.id !== id);
    return { status: 200, text: '{"deleted":true}' };
  }
  const [, slug] = address.match(/^https:\/\/bounda\.dev\/blog\/([^/]+)\/email\.html$/) ?? [];
  if (slug) return instead ?? { status: 200, text: emailOf(slug) };
  if (address === "https://api.resend.com/emails" && method === "POST") {
    mailed.push(JSON.parse(body));
    return { status: 200, text: '{"id":"1"}' };
  }
  unexpected.push(`${method} ${address}`);
  return { status: 404, text: "" };
};

let server: Server;
beforeAll(async () => {
  server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { status, text } = await answer(request.method ?? "", String(request.headers["x-meant-for"]), body);
    response.writeHead(status).end(text);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  posts = [];
  names = [];
  sent = [];
  feedStatus = 200;
  instead = undefined;
  mailed = [];
  refused = undefined;
  contacts = [];
  unexpected = [];
});

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url));

const run = async (
  args: readonly string[] = [],
  key = "re_test",
  settings = config,
  script = "./newsletter.mjs",
): Promise<{ code: number | null; output: string }> => {
  const { port } = server.address() as AddressInfo;
  const child = spawn(process.execPath, ["--import", new URL("./reroute.mjs", import.meta.url).href, path(script), ...args], {
    env: { PATH: process.env.PATH, RESEND_API_KEY: key, TEST_SERVER: `http://127.0.0.1:${port}`, TEST_CONFIG: JSON.stringify(settings) },
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  expect(unexpected).toEqual([]);
  return { code, output };
};

describe("sending new posts", () => {
  it("sends a post to the list, whole, with a link to leave", async () => {
    posts = [post("new", 1, { title: 'Forget "Ana" & <everyone>' })];

    expect((await run()).code).toBe(0);

    expect(sent).toHaveLength(1);
    const [broadcast] = sent as [Broadcast];
    expect(broadcast).toMatchObject({
      name: nameOf("new", 1),
      subject: 'Forget "Ana" & <everyone>',
      from: config.from,
      segment_id: config.segment,
      send: true,
    });
    expect(broadcast.html).toBe(emailOf("new"));
  });

  it("sends each post once, however often it runs", async () => {
    posts = [post("new", 1)];

    await run();
    const again = await run();

    expect(again.code).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("finds a post already sent on any page of Resend's list", async () => {
    names = [...["a", "b", "c", "d"].map((slug) => nameOf(slug, 0)), nameOf("sent", 1)];
    posts = [post("sent", 1), post("new", 2)];

    await run();

    expect(sent.map(({ name }) => name)).toEqual([nameOf("new", 2)]);
  });

  it("leaves out the posts from before the newsletter, and sends the rest oldest first", async () => {
    posts = [post("third", 9), post("first", 0), post("second", 4), post("before", -1)];

    await run();

    expect(sent.map(({ name }) => name)).toEqual([nameOf("first", 0), nameOf("second", 4), nameOf("third", 9)]);
  });

  it("fails when Resend refuses one, and the next run sends only what is missing", async () => {
    posts = [post("first", 1), post("second", 2)];
    refused = nameOf("second", 2);

    const failed = await run();
    expect(failed.code).not.toBe(0);
    expect(failed.output).toContain("500");

    refused = undefined;
    expect((await run()).code).toBe(0);
    expect(sent.map(({ name }) => name)).toEqual([nameOf("first", 1), nameOf("second", 2)]);
  });

  it("only says what it would send with --dry-run", async () => {
    posts = [post("new", 1)];

    const { code, output } = await run(["--dry-run"]);

    expect(code).toBe(0);
    expect(output).toContain(`would send ${address("new")}`);
    expect(sent).toEqual([]);
  });

  it("sends a post once though its address changes later", async () => {
    posts = [post("old-name", 1), post("other", 2)];
    await run();
    posts = [post("new-name", 1), post("other", 2)];

    const { code, output } = await run();
    expect(code).toBe(0);
    expect(output).toContain(`${address("new-name")} taken for ${address("old-name")}`);
    expect(sent.map(({ name }) => name)).toEqual([nameOf("old-name", 1), nameOf("other", 2)]);

    posts = [post("new-name", 1), post("another", 1), post("other", 2)];
    await run();
    expect(sent.map(({ name }) => name)).toEqual([nameOf("old-name", 1), nameOf("other", 2), nameOf("another", 1)]);
  });

  it("knows a post sent when broadcasts were named after the address alone", async () => {
    names = [address("new")];
    posts = [post("new", 1)];

    await run();

    expect(sent).toEqual([]);
  });

  it("sends both posts of one day, though the second comes later", async () => {
    posts = [post("morning", 1)];
    await run();
    posts = [post("morning", 1), post("evening", 1)];
    await run();

    expect(sent.map(({ name }) => name)).toEqual([nameOf("morning", 1), nameOf("evening", 1)]);
  });

  it.each<[string, () => void]>([
    ["does not answer", () => (feedStatus = 500)],
    ["has no posts", () => (posts = [])],
    ["has the new post without its text", () => (posts = [post("new", 1, { content: "" })])],
  ])("fails, and sends nothing, when the feed %s", async (_, breakIt) => {
    posts = [post("new", 1)];
    breakIt();

    expect((await run()).code).not.toBe(0);
    expect(sent).toEqual([]);
  });

  it.each([
    ["is not there", { status: 404, text: "Not found" }],
    ["is some other page", { status: 200, text: "<h1>Bounda</h1>" }],
  ])("fails, and sends nothing, when the email of a post %s", async (_, served) => {
    posts = [post("new", 1)];
    instead = served;

    expect((await run()).code).not.toBe(0);
    expect(sent).toEqual([]);
  });

  it("mails one post to us and nobody else with --test", async () => {
    posts = [post("old", -9), post("new", 1)];

    expect((await run(["--test", "old"])).code).toBe(0);
    expect(mailed).toMatchObject([{ to: ["privacy@bounda.dev"], subject: "[Test] The post old" }]);
    expect(mailed[0]?.html).not.toContain("RESEND_UNSUBSCRIBE_URL");
    expect(sent).toEqual([]);

    expect((await run(["--test", "unknown"])).code).not.toBe(0);
    expect((await run(["--test"])).code).not.toBe(0);
    expect(mailed).toHaveLength(1);
  });

  it("sends nothing while it is off, and that is no failure", async () => {
    posts = [post("new", 1)];

    expect((await run([], "re_test", { ...config, enabled: false })).code).toBe(0);
    expect(sent).toEqual([]);
  });

  it("fails without the key", async () => {
    posts = [post("new", 1)];

    expect((await run([], "")).code).toBe(1);
    expect(sent).toEqual([]);
  });
});

describe("deleting whoever unsubscribed", () => {
  const forget = (settings = config) => run([], "re_test", settings, "./unsubscribed.mjs");
  const contact = (id: string, unsubscribed: boolean) => ({ id, email: `${id}@example.com`, unsubscribed });

  it("deletes them, on every page, keeps everyone else, and names nobody in the log", async () => {
    contacts = [contact("a", true), contact("b", false), contact("c", true), contact("d", false), contact("e", true)];

    const { code, output } = await forget();

    expect(code).toBe(0);
    expect(contacts.map(({ id }) => id)).toEqual(["b", "d"]);
    expect(output).toContain("deleted 3");
    expect(output).not.toContain("@example.com");
  });

  it("fails when Resend refuses, and the next run deletes who is left", async () => {
    contacts = [contact("a", true), contact("b", true)];
    refused = "b";
    expect((await forget()).code).not.toBe(0);

    refused = undefined;
    expect((await forget()).code).toBe(0);
    expect(contacts).toEqual([]);
  });

  it("touches nobody while the newsletter is off", async () => {
    contacts = [contact("a", true)];

    expect((await forget({ ...config, enabled: false })).code).toBe(0);
    expect(contacts).toHaveLength(1);
  });
});
