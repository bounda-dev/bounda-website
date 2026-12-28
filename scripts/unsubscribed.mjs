// Deletes from Resend whoever has unsubscribed: it stops mailing them, but keeps the address until
// someone deletes it, and /privacy/ promises that it goes. Run by .github/workflows/newsletter.yml.
// The log is public, so it says how many and never who.
//
//   RESEND_API_KEY=… node scripts/unsubscribed.mjs

import { all, config, ready, resend } from "./resend.mjs";

ready();

const left = (await all(`/segments/${config.segment}/contacts`)).filter(({ unsubscribed }) => unsubscribed);
for (const { id } of left) await resend(`/contacts/${id}`, { method: "DELETE" });
console.log(`newsletter: deleted ${left.length} who had unsubscribed`);
