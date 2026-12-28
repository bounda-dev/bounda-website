// Throwaway, never merged: one real broadcast to our own address alone, to see the link to leave work.
//   --test send    makes a segment with that address only and mails it a post
//   --test status  says whether it has left
//   --test clean   deletes the contact and the segment
import { CONTACT } from "../src/privacy.ts";
import { all, config, ready, resend } from "./resend.mjs";

ready();
const NAME = "Unsubscribe test";
const POST = "https://bounda.dev/blog/a-command-is-a-file/";
const mode = process.argv.at(-1);
const wait = () => new Promise((resolve) => setTimeout(resolve, 600));
const at = `/contacts/${encodeURIComponent(CONTACT)}`;
const contact = () => resend(at).catch((error) => (/: 404 /.test(error.message) ? undefined : Promise.reject(error)));
const ours = (await all("/segments")).filter(({ name }) => name === NAME);
await wait();

const clean = async (segments) => {
  if (await contact()) await resend(at, { method: "DELETE" });
  for (const { id } of segments) {
    await wait();
    if (id !== config.segment) await resend(`/segments/${id}`, { method: "DELETE" });
  }
  console.log(`probe: clean, contact ${(await contact()) ? "still there" : "gone"}`);
};

if (mode === "send") {
  if (ours.length > 0 || (await contact())) throw new Error("already there: not touching it");
  const page = await fetch(`${POST}email.html`);
  const html = await page.text();
  if (!page.ok || !html.includes("{{{RESEND_UNSUBSCRIBE_URL}}}")) throw new Error("no email");
  const segment = await resend("/segments", { method: "POST", body: JSON.stringify({ name: NAME }) });
  try {
    await wait();
    await resend("/contacts", { method: "POST", body: JSON.stringify({ email: CONTACT, unsubscribed: false, segments: [{ id: segment.id }] }) });
    await wait();
    const members = await all(`/segments/${segment.id}/contacts`);
    if (segment.id === config.segment || members.length !== 1 || members[0].email !== CONTACT) throw new Error(`the segment holds ${members.length}, not us alone`);
    await wait();
    const { id } = await resend("/broadcasts", {
      method: "POST",
      body: JSON.stringify({ segment_id: segment.id, from: config.from, subject: "[Unsubscribe test] A command is a file", name: "unsubscribe-test", html, send: true }),
    });
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    console.log(`probe: broadcast to 1, ${(await resend(`/broadcasts/${id}`)).status}`);
  } catch (error) {
    await clean([segment]);
    throw error;
  }
} else if (mode === "status") {
  const found = await contact();
  console.log(`probe: contact ${found ? `unsubscribed=${found.unsubscribed}` : "gone"}`);
} else if (mode === "clean") await clean(ours);
else throw new Error("send, status or clean");
