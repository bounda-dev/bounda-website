// Preloaded by newsletter.test.ts into the script it runs: every request goes to the test's own
// server, with the address it was meant for in a header, so none can reach the feed or Resend.
const real = globalThis.fetch;
globalThis.fetch = (url, init = {}) =>
  real(process.env.TEST_SERVER, { ...init, headers: { ...init.headers, "x-meant-for": String(url) } });
