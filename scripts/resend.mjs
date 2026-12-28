// What the newsletter's scripts share: a call to Resend that fails loudly, and a list read whole.

import { readFileSync } from "node:fs";

const RESEND = "https://api.resend.com";

export const config = JSON.parse(readFileSync(new URL("../src/newsletter.json", import.meta.url), "utf8"));

/** Ends the script if there is nothing to do, or no way to do it. */
export const ready = () => {
  if (!config.enabled) {
    console.log("newsletter: off (src/newsletter.json), nothing to do");
    process.exit(0);
  }
  if (!process.env.RESEND_API_KEY || !config.segment) {
    console.error("newsletter: RESEND_API_KEY and the segment in src/newsletter.json are both needed");
    process.exit(1);
  }
};

export const resend = async (path, init = {}) => {
  const response = await fetch(`${RESEND}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json", ...init.headers },
  });
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
};

/** Every item of a list, across pages. */
export const all = async (path) => {
  const items = [];
  for (let after; ; ) {
    const page = await resend(`${path}?limit=100${after ? `&after=${after}` : ""}`);
    items.push(...page.data);
    if (!page.has_more || page.data.length === 0) return items;
    after = page.data.at(-1).id;
  }
};
