import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BASALT, BONE } from "../src/email/frame";
import { LOCALES } from "../src/i18n";
import newsletter from "../src/newsletter.json";

// Reads what `pnpm build` left in dist/, which is what a merge publishes.

const SITE = "https://bounda.dev";
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = `${root}dist/`;
if (!existsSync(`${dist}index.html`)) throw new Error("dist/ is missing: run `pnpm build` first");

const files = readdirSync(dist, { recursive: true, encoding: "utf8" })
  .filter((file) => statSync(`${dist}${file}`).isFile())
  .map((file) => file.replaceAll("\\", "/"));
const read = (file: string): string => readFileSync(`${dist}${file}`, "utf8");

const unescape = (text: string): string =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&(?:quot|#34);/g, '"')
    .replace(/&(?:#39|#x27|apos);/g, "'")
    .replace(/&(?:amp|#38);/g, "&");

/** The value of an attribute in each tag that has it. */
const attributes = (html: string, tag: string, name: string): string[] =>
  [...html.matchAll(new RegExp(`<${tag}\\b[^>]*?\\s${name}="([^"]*)"`, "g"))].map(([, value]) => unescape(value ?? ""));

/** Every page, by its address. The emails of the posts are not pages: nobody browses to them. */
const pages = new Map<string, string>(
  files.filter((file) => file.endsWith(".html") && !file.endsWith("/email.html")).map((file) => [`/${file.replace(/index\.html$/, "")}`, read(file)]),
);

interface Source {
  readonly slug: string;
  readonly draft: boolean;
  readonly headings: readonly string[];
}

const sources: readonly Source[] = readdirSync(`${root}src/content/blog`)
  .filter((file) => file.endsWith(".md"))
  .map((file) => {
    const [, frontMatter = "", body = ""] = readFileSync(`${root}src/content/blog/${file}`, "utf8").split(/^---$/m);
    return {
      slug: file.replace(/\.md$/, ""),
      draft: /^draft:\s*true\s*$/m.test(frontMatter),
      headings: [...body.replace(/^```[\s\S]*?^```/gm, "").matchAll(/^## (.+)$/gm)].map(([, heading]) => heading ?? ""),
    };
  });
const published = sources.filter(({ draft }) => !draft);
const drafts = sources.filter(({ draft }) => draft);

/** The words a reader sees, without spacing, marks or quotes, which the Markdown, the feed and the page each write their way. */
const text = (html: string): string => unescape(html.replace(/<[^>]*>/g, "")).replace(/[\s`*'"‘’“”]+/g, "");

describe("links", () => {
  /** Whether an address of this site is served as written, without a redirect, and has the part it points at. */
  const served = (href: string, from: string): boolean => {
    const { pathname, hash } = new URL(href, `${SITE}${from}`);
    const page = pages.get(pathname);
    if (page === undefined) return files.includes(decodeURIComponent(pathname.slice(1))) && !pathname.endsWith("/");
    return !hash || attributes(page, "[a-z][a-z0-9]*", "id").includes(decodeURIComponent(hash.slice(1)));
  };

  it.each([...pages.keys()])("%s links only to what this site serves", (from) => {
    const html = pages.get(from) ?? "";
    const images = [...html.matchAll(/<meta (?:property="og:image"|name="twitter:image") content="([^"]*)"/g)].map(([, image]) => image ?? "");
    expect(images).toHaveLength(2);
    const targets = [...attributes(html, "(?:a|link)", "href"), ...attributes(html, "(?:script|img|source|video)", "src"), ...images];
    const ours = targets.filter((target) => new URL(target, `${SITE}${from}`).origin === SITE);

    expect(ours).not.toEqual([]);
    // The 404 page answers at whatever address was asked for, so its own is not one that is served.
    expect(ours.filter((target) => from !== "/404.html" || !target.startsWith(`${SITE}/404`)).filter((target) => !served(target, from))).toEqual([]);
  });

  it("the sitemap lists every page that search engines may index, and no other", () => {
    const listed = [...read("sitemap-0.xml").matchAll(/<loc>([^<]*)<\/loc>/g)].map(([, address]) => (address ?? "").replace(SITE, ""));
    const indexable = [...pages].filter(([, html]) => !/<meta name="robots" content="noindex"/.test(html)).map(([address]) => address);

    expect(indexable).toContain("/");
    expect(listed.toSorted()).toEqual(indexable.toSorted());
  });
});

describe("the blog", () => {
  it.each(published.map(({ slug }) => slug))("%s is published, and so is each of its translations", (slug) => {
    const translated = LOCALES.filter((locale) => locale !== "en" && existsSync(`${root}src/content/translations/${locale}/${slug}.md`));

    expect([...pages.keys()]).toEqual(expect.arrayContaining([`/blog/${slug}/`, ...translated.map((locale) => `/${locale}/blog/${slug}/`)]));
  });

  it("holds nothing of a draft", () => {
    const listings = ["blog/rss.xml", "llms.txt", "sitemap-0.xml"].map(read);
    for (const { slug } of drafts) {
      expect(files.filter((file) => file.includes(`blog/${slug}`))).toEqual([]);
      for (const content of [...pages.values(), ...listings]) expect(content.includes(`/blog/${slug}`), slug).toBe(false);
    }
  });
});

// scripts/newsletter.mjs mails each post from here, and knows it by its address.
describe("the feed", () => {
  const field = (item: string, name: string): string => unescape(item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? "");
  const items = [...read("blog/rss.xml").matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item = ""]) => ({
    link: field(item, "link"),
    date: new Date(field(item, "pubDate")),
    content: field(item, "content:encoded"),
  }));

  it("has every published post, at the address it is served at", () => {
    expect(items.map(({ link }) => link).toSorted()).toEqual(published.map(({ slug }) => `${SITE}/blog/${slug}/`).toSorted());
    for (const { date } of items) expect(date.getTime()).not.toBeNaN();
  });

  it.each(published)("carries $slug in full", ({ slug, headings }) => {
    const content = text(items.find(({ link }) => link.endsWith(`/${slug}/`))?.content ?? "");

    expect(headings.length).toBeGreaterThan(0);
    for (const heading of headings) expect(content).toContain(text(heading));
    expect(text(pages.get(`/blog/${slug}/`) ?? "")).toContain(content);
  });
});

// What scripts/newsletter.mjs sends for each post.
describe("the emails", () => {
  it.each(published)("$slug goes in full, with nothing a mail client cannot resolve", ({ slug, headings }) => {
    const html = read(`blog/${slug}/email.html`);

    for (const heading of headings) expect(text(html)).toContain(text(heading));
    expect(html).toContain('href="{{{RESEND_UNSUBSCRIBE_URL}}}"');
    expect(html).not.toMatch(/var\(--|undefined|<script/);
    // Gmail cuts a longer one, and the link to leave with it.
    expect(Buffer.byteLength(html)).toBeLessThan(102_000);
    const targets = [...attributes(html, "a", "href"), ...attributes(html, "img", "src"), ...[...html.matchAll(/url\(([^)]*)\)/g)].map(([, url]) => url ?? "")];
    for (const target of targets.filter((target) => !target.startsWith("{{{"))) {
      expect(target).toMatch(/^(?:https:|mailto:)/);
      const { origin, pathname } = new URL(target);
      if (origin === SITE) expect(pages.has(pathname) || files.includes(pathname.slice(1)), target).toBe(true);
    }
  });

  it("are in the colours of the site", () => {
    const tokens = readFileSync(`${root}src/styles/tokens.css`, "utf8");
    const [bone = ""] = tokens.match(/:root \{[^}]*\}/) ?? [];
    const [basalt = ""] = tokens.match(/:root\[data-theme="dark"\] \{[^}]*\}/) ?? [];
    for (const [token, value] of Object.entries(BONE)) expect(bone).toContain(`--${token}: ${value};`);
    for (const [token, value] of Object.entries(BASALT)) expect(basalt).toContain(`--${token}: ${value};`);
  });

  it.each(published)("$slug has every colour in dark mode too", ({ slug }) => {
    const html = read(`blog/${slug}/email.html`);
    const [dark = ""] = html.match(/@media \(prefers-color-scheme:dark\)\{.*?\}\}/) ?? [];
    const used = new Set([...html.matchAll(/ style="([^"]*)"/g)].flatMap(([, style = ""]) => style.match(/(?:color:|background:|solid )#[\da-f]{6}/g) ?? []));
    expect(used.size).toBeGreaterThan(5);
    for (const colour of used) expect(dark).toContain(`[style*="${colour}"]`);
  });
});

// The forms and the Worker know each other only by these names (worker/index.ts).
describe("the newsletter's forms", () => {
  const worker = readFileSync(`${root}worker/index.ts`, "utf8");
  const forms = (html: string, action: string): string[] =>
    [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(([form]) => form).filter((form) => attributes(form, "form", "action").includes(action));

  it("every post asks for the address the Worker reads, and none while the newsletter is off", () => {
    const posts = [...pages].filter(([address]) => /^\/(?:[a-z-]+\/)?blog\/[^/]+\//.test(address));
    expect(posts.length).toBeGreaterThanOrEqual(published.length);
    for (const [address, html] of posts) {
      const [form = "", ...more] = forms(html, "/api/subscribe");
      expect(more, address).toEqual([]);
      if (!newsletter.enabled) {
        expect(form, address).toBe("");
        continue;
      }
      expect(attributes(form, "form", "method"), address).toEqual(["post"]);
      expect(attributes(form, "input", "name").toSorted(), address).toEqual(["email", "website"]);
    }
  });

  it("the confirmation page posts back the token the Worker puts in it", () => {
    const [form = ""] = forms(pages.get("/newsletter/confirm/") ?? "", "/api/confirm");
    expect(attributes(form, "form", "method")).toEqual(["post"]);
    expect(attributes(form, "input", "name")).toEqual(["t"]);
  });

  it("every page the Worker sends someone to exists", () => {
    const states = [...new Set(worker.match(/\/newsletter\/[a-z-]+\//g))];
    expect(states.length).toBeGreaterThan(0);
    for (const state of states) expect(pages.has(state), state).toBe(true);
  });
});
