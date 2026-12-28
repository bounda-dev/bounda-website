// Sends each new post of the blog's feed to the newsletter, once. Run by
// .github/workflows/newsletter.yml after each deploy; it reads the live feed, so a post goes out only
// once it is there. A post counts as sent when a Resend broadcast is named after it, so a run that is
// repeated, or one that fails halfway, never sends twice.
//
//   RESEND_API_KEY=… node scripts/newsletter.mjs                # send what is missing
//   RESEND_API_KEY=… node scripts/newsletter.mjs --dry-run      # only say what it would send
//   RESEND_API_KEY=… node scripts/newsletter.mjs --test <slug>  # mail that post to us and nobody else
//
// Off while src/newsletter.json says `"enabled": false`. Posts published before its `since` are
// never sent.

import { CONTACT } from "../src/privacy.ts";
import { all, config, ready, resend } from "./resend.mjs";

const FEED = "https://bounda.dev/blog/rss.xml";

const dryRun = process.argv.includes("--dry-run");
const testing = process.argv.includes("--test");
const slug = testing ? process.argv[process.argv.indexOf("--test") + 1] : undefined;

ready();

const unescape = (text) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

const field = (item, name) => {
  const match = item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  if (!match) return "";
  const value = match[1].trim();
  const cdata = value.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  return cdata ? cdata[1] : unescape(value);
};

const answer = await fetch(FEED);
if (!answer.ok) throw new Error(`${FEED}: ${answer.status}`);
const feed = await answer.text();
const published = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)]
  .map(([, item]) => ({
    title: field(item, "title"),
    link: field(item, "link"),
    date: new Date(field(item, "pubDate")),
    content: field(item, "content:encoded"),
  }))
  .sort((a, b) => a.date - b.date);
// The blog has posts, so a feed without any is a broken one, not a quiet week.
if (published.length === 0) throw new Error(`${FEED}: no posts in it`);

const UNSUBSCRIBE = "{{{RESEND_UNSUBSCRIBE_URL}}}";

/** The email of a post, as the site built it (src/email/post.ts). */
const email = async (post) => {
  const url = `${post.link}email.html`;
  const page = await fetch(url);
  const html = await page.text();
  if (!page.ok || !html.includes(UNSUBSCRIBE)) throw new Error(`${url}: ${page.status}, not the email of a post`);
  return html;
};

if (testing) {
  const post = published.find(({ link }) => link.endsWith(`/blog/${slug}/`));
  if (!post) throw new Error(`${FEED}: no post ${slug}`);
  await resend("/emails", {
    method: "POST",
    body: JSON.stringify({
      from: config.from,
      to: [CONTACT],
      subject: `[Test] ${post.title}`,
      // Only a broadcast has a link to leave: here it goes nowhere.
      html: (await email(post)).replace(UNSUBSCRIBE, post.link),
    }),
  });
  console.log(`newsletter: sent ${post.link} to ${CONTACT} only`);
  process.exit(0);
}

const day = (post) => post.date.toISOString().slice(0, 10);
const live = new Set(published.map(({ link }) => link));
/** What was sent, by the names of the broadcasts: the day and the address of each post, or only the address. */
const sent = (await all("/broadcasts")).map(({ name }) => ({ date: name.split(" ").at(-2), link: name.split(" ").at(-1) }));
const renamed = sent.filter(({ link }) => !live.has(link));
const wasSent = (post) => {
  if (sent.some(({ link }) => link === post.link)) return true;
  // One sent that day under an address the feed no longer has is taken for this post, once, since a
  // post mailed twice cannot be taken back; if it is another post, the log says why it did not go.
  const index = renamed.findIndex(({ date }) => date === day(post));
  if (index < 0) return false;
  const [{ link }] = renamed.splice(index, 1);
  console.log(`newsletter: ${post.link} taken for ${link}, already sent`);
  return true;
};

const missing = published.filter((post) => post.date >= new Date(config.since) && !wasSent(post));
if (missing.length === 0) console.log("newsletter: nothing new");
for (const post of missing) {
  if (!post.content.trim()) throw new Error(`${post.link}: no text in the feed`);
  if (dryRun) {
    console.log(`newsletter: would send ${post.link}`);
    continue;
  }
  await resend("/broadcasts", {
    method: "POST",
    body: JSON.stringify({
      segment_id: config.segment,
      from: config.from,
      subject: post.title,
      name: `${day(post)} ${post.link}`,
      html: await email(post),
      send: true,
    }),
  });
  console.log(`newsletter: sent ${post.link}`);
}
