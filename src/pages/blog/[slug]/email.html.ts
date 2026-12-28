import type { APIRoute, GetStaticPaths } from "astro";
import { type Article, articles } from "../../../blog";
import { postEmail } from "../../../email/post";

// Each post as the newsletter mails it, at /blog/<post>/email.html: scripts/newsletter.mjs sends what
// is here, and `pnpm dev` shows the one of a draft.
export const getStaticPaths = (async () =>
  (await articles("en")).map((article) => ({ params: { slug: article.slug }, props: { article } }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ readonly article: Article }> = ({ props: { article } }) =>
  new Response(postEmail(article), { headers: { "Content-Type": "text/html; charset=utf-8" } });
