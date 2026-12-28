import { type Article, AUTHOR, readingMinutes } from "../blog";
import { formatDate, LANGUAGES, postPath } from "../i18n";
import { BONE, DISPLAY, escapeHtml, frame, LABEL, MONO } from "./frame";

// A post as scripts/newsletter.mjs mails it: the page of the blog, in the order the page has.

const SITE = "https://bounda.dev";
const text = LANGUAGES.en;

/** How wide the title's image is set. A phone shrinks it to fit. */
export const TITLE_WIDTH = 520;

const RULE = `1px solid ${BONE.rule}`;

// src/styles/prose.css, one element at a time. Code wraps: many clients cannot scroll a block, and
// one long line would widen the whole email.
const STYLES: Readonly<Record<string, string>> = {
  p: "margin:0 0 22px;",
  h2: `margin:44px 0 14px;font-family:${DISPLAY};font-weight:600;font-size:23px;line-height:1.2;`,
  h3: `margin:34px 0 10px;font-family:${DISPLAY};font-weight:600;font-size:18px;line-height:1.25;`,
  a: `color:${BONE["accent-text"]};text-decoration:underline;`,
  strong: "font-weight:600;",
  ul: "margin:0 0 22px;padding:0 0 0 22px;",
  ol: "margin:0 0 22px;padding:0 0 0 22px;",
  li: "margin:0 0 6px;",
  blockquote: `margin:0 0 22px;padding:0 0 0 20px;border-left:2px solid ${BONE.accent};color:${BONE.muted};`,
  hr: `margin:38px 0;border:0;border-top:${RULE};`,
  pre: `margin:0 0 22px;padding:16px 18px;border:${RULE};border-radius:2px;background:${BONE.surface};color:${BONE.text};font-family:${MONO};font-size:13px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;`,
  table: "width:100%;margin:0 0 22px;border-collapse:collapse;font-size:14px;line-height:1.5;",
  th: `padding:0 10px 8px 0;border-bottom:${RULE};text-align:left;vertical-align:bottom;color:${BONE.muted};${LABEL}font-size:10px;`,
  td: `padding:9px 10px 9px 0;border-bottom:${RULE};vertical-align:top;`,
  img: "display:block;max-width:100%;height:auto;margin:0 0 22px;border:0;",
};
const INLINE_CODE = `padding:1px 5px;border:${RULE};border-radius:2px;background:${BONE.surface};font-family:${MONO};font-size:.875em;overflow-wrap:anywhere;`;

const dress = (html: string): string =>
  html.replace(/<(p|h2|h3|a|strong|ul|ol|li|blockquote|hr|table|th|td|img|code)(?=[\s>])/g, (tag, name) => `${tag} style="${name === "code" ? INLINE_CODE : STYLES[name]}"`);

/** A block of code in the site's colours, as values. What is in the colour of the text needs no style. */
const code = (block: string): string =>
  block
    .replace(/<pre[^>]*>/, `<pre style="${STYLES.pre}">`)
    .replace(/<code[^>]*>/, `<code style="font-family:${MONO};">`)
    .replace(/<span class="line">/g, "<span>")
    .replace(/<span style="([^"]*)">/g, (_, style: string) => {
      const kept = style.replace(/color:var\(--text\);?/, "").replace(/var\(--([\w-]+)\)/g, (_all, token: keyof typeof BONE) => BONE[token]);
      return kept ? `<span style="${kept}">` : "<span>";
    });

const content = (html: string): string =>
  html
    .split(/(<pre[\s\S]*?<\/pre>)/)
    .map((part) => (part.startsWith("<pre") ? code(part) : dress(part)))
    .join("")
    .replace(/(href|src)="\//g, `$1="${SITE}/`);

const item = (html: string) => `<span style="white-space:nowrap;margin-right:20px;">${html}</span> `;

export const postEmail = (article: Article): string => {
  const { slug, title, description, date, kind, tryIt } = article;
  const link = `${SITE}${postPath("en", slug)}`;
  const quiet = `color:${BONE.muted};text-decoration:underline;`;
  return frame({
    title,
    preview: description,
    body: `<p style="margin:44px 0 12px;color:${BONE.muted};${LABEL}"><a href="${SITE}/blog/" style="color:${BONE.muted};text-decoration:none;">${text.blog}</a>&nbsp; / &nbsp;${text.kinds[kind]}</p>
<h1 style="margin:0 0 16px;font-family:${DISPLAY};font-weight:600;font-size:34px;line-height:1.15;"><a href="${link}" style="color:${BONE.text};text-decoration:none;"><img src="${link}title.png" width="${TITLE_WIDTH}" alt="${escapeHtml(title)}" style="display:block;width:100%;max-width:${TITLE_WIDTH}px;height:auto;border:0;"></a></h1>
<p style="margin:0 0 24px;font-size:18px;line-height:1.55;color:${BONE.muted};">${escapeHtml(description)}</p>
<p style="margin:0 0 ${tryIt ? 12 : 40}px;padding:18px 0 0;border-top:${RULE};font-family:${MONO};font-size:12px;color:${BONE.muted};">${item(`${text.by} <a href="${AUTHOR.url}" style="color:${BONE.text};text-decoration:none;">${AUTHOR.name}</a>`)}${item(formatDate("en", date))}${item(text.minutes(readingMinutes(article)))}</p>
${tryIt ? `<p style="margin:0 0 40px;"><a href="${escapeHtml(tryIt.href)}" style="color:${BONE.text};text-decoration:none;${LABEL}">${text.seeItRun} <span style="color:${BONE.accent};">&mdash;</span></a></p>` : ""}
${content(article.entry.rendered?.html ?? "")}
<div align="right"><img src="${SITE}/newsletter/close.png" width="14" height="26" alt="" style="border:0;"></div>`,
    footer: `<a href="${link}" style="${quiet}">Read it on the blog</a>. You get this because you subscribed at bounda.dev.<br><a href="{{{RESEND_UNSUBSCRIBE_URL}}}" style="${quiet}">Unsubscribe</a> &nbsp;·&nbsp; <a href="${SITE}/privacy/" style="${quiet}">Privacy</a>`,
  });
};
