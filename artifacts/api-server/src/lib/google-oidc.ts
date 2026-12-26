import { createPublicKey, verify, type JsonWebKeyInput } from "node:crypto";

const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
type Jwk = JsonWebKeyInput["key"] & { kid?: string };
let cached: { keys: Jwk[]; until: number } | undefined;

async function googleKeys(): Promise<Jwk[]> {
  if (cached && cached.until > Date.now()) return cached.keys;
  const response = await fetch(CERTS_URL, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Google certificates returned HTTP ${response.status}`);
  const { keys } = (await response.json()) as { keys: Jwk[] };
  cached = { keys, until: Date.now() + 60 * 60_000 };
  return keys;
}

/** True only for a current Google-signed ID token for this audience and account. */
export async function verifyGoogleIdToken(
  token: string,
  expected: { audience: string; email: string },
  loadKeys: () => Promise<Jwk[]> = googleKeys,
): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  let header: { alg?: string; kid?: string };
  let claims: { iss?: string; aud?: string; email?: string; email_verified?: boolean; exp?: number };
  try {
    header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (header?.alg !== "RS256" || !header.kid) return false;
  const jwk = (await loadKeys()).find((key) => key.kid === header.kid);
  if (!jwk) return false;
  const signed = verify(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    createPublicKey({ key: jwk, format: "jwk" }),
    Buffer.from(parts[2]!, "base64url"),
  );
  return signed &&
    (claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com") &&
    claims.aud === expected.audience &&
    claims.email === expected.email && claims.email_verified === true &&
    typeof claims.exp === "number" && claims.exp * 1000 > Date.now();
}
