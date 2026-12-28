// Preloaded by newsletter.test.ts into the script it runs. Every request goes to the test's own
// server, with the address it was meant for in a header, so none can reach the feed or Resend; and
// src/newsletter.json reads as the test's settings, so turning the newsletter off fails no test.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { TEST_SERVER, TEST_CONFIG } = process.env;

const request = globalThis.fetch;
globalThis.fetch = (url, init = {}) =>
  request(TEST_SERVER, { ...init, headers: { ...init.headers, "x-meant-for": String(url) } });

const read = fs.readFileSync;
fs.readFileSync = (path, ...rest) => (String(path).endsWith("/src/newsletter.json") ? TEST_CONFIG : read(path, ...rest));
syncBuiltinESMExports();
