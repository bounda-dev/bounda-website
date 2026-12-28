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

const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Links in the feed may be relative to the site; in an email they must be absolute.
const absolute = (html) => html.replace(/(href|src)="\//g, '$1="https://bounda.dev/');

// The feed carries no styles, and mail clients drop a stylesheet, so each element takes its own. Code
// wraps: many clients cannot scroll a block, and one long line would widen the whole email.
const STYLES = {
  pre: "margin:20px 0;padding:14px 16px;background:#F6F4EF;border:1px solid #D3CFC5;border-radius:4px;font-size:13px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;",
  code: "font-family:ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere;",
  table: "width:100%;margin:20px 0;border-collapse:collapse;font-size:14px;line-height:1.45;",
  th: "padding:8px 10px 8px 0;border-bottom:1px solid #1A1916;text-align:left;vertical-align:top;",
  td: "padding:8px 10px 8px 0;border-bottom:1px solid #D3CFC5;vertical-align:top;",
  img: "display:block;max-width:100%;height:auto;margin:20px 0;",
  a: "color:#8A5508;",
};
const styled = (html) => html.replace(/<(pre|code|table|th|td|img|a)(?=[\s>])/g, (tag, name) => `${tag} style="${STYLES[name]}"`);

const email = (post) => `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px;background:#ECEAE4;color:#1A1916;font:16px/1.6 -apple-system,'Segoe UI',sans-serif;">
<div style="max-width:620px;margin:0 auto;">
<p style="margin:0 0 8px;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#5F5B53;">Bounda blog</p>
<h1 style="margin:0 0 24px;font-size:28px;line-height:1.15;"><a href="${post.link}" style="color:#1A1916;text-decoration:none;">${escape(post.title)}</a></h1>
${styled(absolute(post.content))}
<hr style="border:0;border-top:1px solid #D3CFC5;margin:32px 0 16px;">
<p style="font-size:13px;color:#5F5B53;">Read it on <a href="${post.link}" style="color:#8A5508;">bounda.dev</a>. You get this because you subscribed there. <a href="{{{RESEND_UNSUBSCRIBE_URL}}}" style="color:#8A5508;">Unsubscribe</a>.</p>
</div>
</body>
</html>`;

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
      html: email(post).replace("{{{RESEND_UNSUBSCRIBE_URL}}}", post.link),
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
      html: email(post),
      send: true,
    }),
  });
  console.log(`newsletter: sent ${post.link}`);
}
