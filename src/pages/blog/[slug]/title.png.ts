import type { APIRoute, GetStaticPaths } from "astro";
import { type Article, articles } from "../../../blog";
import { BONE } from "../../../email/frame";
import { TITLE_WIDTH } from "../../../email/post";
import { titleImage } from "../../../social-card";

// The title of each post in the display face, for its email: most mail clients load no web font.
export const getStaticPaths = (async () =>
  (await articles("en")).map((article) => ({ params: { slug: article.slug }, props: { article } }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ readonly article: Article }> = async ({ props: { article } }) =>
  new Response(await titleImage(article.title, TITLE_WIDTH, BONE), { headers: { "Content-Type": "image/png" } });
