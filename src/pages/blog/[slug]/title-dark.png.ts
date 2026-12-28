import type { APIRoute } from "astro";
import type { Article } from "../../../blog";
import { BASALT } from "../../../email/frame";
import { TITLE_WIDTH } from "../../../email/post";
import { titleImage } from "../../../social-card";

// title.png on Basalt, for a reader in dark mode.
export { getStaticPaths } from "./title.png";

export const GET: APIRoute<{ readonly article: Article }> = async ({ props: { article } }) =>
  new Response(await titleImage(article.title, TITLE_WIDTH, BASALT), { headers: { "Content-Type": "image/png" } });
