// Tells a GitHub Actions workflow of this organization from anyone else, by the token GitHub signs
// for each run (OpenID Connect), so that no secret is shared with it.
// https://docs.github.com/actions/concepts/security/openid-connect

const ISSUER = "https://token.actions.githubusercontent.com";
const OWNER = "bounda-dev";

interface Claims {
  readonly iss?: unknown;
  readonly aud?: unknown;
  readonly exp?: unknown;
  readonly repository_owner?: unknown;
}

const bytes = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));

const parsed = <T>(part: string): T => JSON.parse(new TextDecoder().decode(bytes(part))) as T;

/** Whether the request carries a token GitHub signed for a workflow of ours, for this address, and still valid. */
export const isOurWorkflow = async (request: Request, audience: string): Promise<boolean> => {
  const [header, payload, signature] = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "").split(".");
  if (!header || !payload || !signature) return false;
  try {
    const claims = parsed<Claims>(payload);
    if (claims.iss !== ISSUER || claims.aud !== audience || claims.repository_owner !== OWNER) return false;
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) return false;

    const { kid } = parsed<{ kid?: string }>(header);
    const { keys } = (await (await fetch(`${ISSUER}/.well-known/jwks`)).json()) as { keys: (JsonWebKey & { kid?: string })[] };
    const jwk = keys.find((key) => key.kid === kid);
    if (!jwk) return false;
    // The algorithm is fixed here and never read from the token.
    const rs256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", jwk, rs256, false, ["verify"]);
    return await crypto.subtle.verify(rs256.name, key, bytes(signature), new TextEncoder().encode(`${header}.${payload}`));
  } catch {
    return false;
  }
};
