import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";

/** The header in which Cloudflare Access tells the Worker who signed in. */
export const assertionHeader = "Cf-Access-Jwt-Assertion";

/** The Cloudflare Access application in front of the Worker. */
export interface AccessApplication {
  /** The team domain, such as `https://team.cloudflareaccess.com`: it issues and signs every assertion. */
  readonly team: string;
  /** The application's AUD tag, so an assertion made for another application is refused. */
  readonly audience: string;
}

// An isolate serves many requests, so it keeps the keys instead of fetching them for each.
const keySets = new Map<string, JWTVerifyGetKey>();

/**
 * Whether Cloudflare Access signed the caller in. The Worker checks the assertion itself, so a hostname that has lost
 * its Access application answers nobody. It throws when the signing keys cannot be reached.
 */
export async function signedIn(request: Request, application: AccessApplication): Promise<boolean> {
  const assertion = request.headers.get(assertionHeader);
  if (assertion === null) return false;
  try {
    await jwtVerify(assertion, keysOf(application.team), {
      issuer: application.team,
      audience: application.audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    });
    return true;
  } catch (error) {
    if (error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout)) return false;
    throw error;
  }
}

function keysOf(team: string): JWTVerifyGetKey {
  let keys = keySets.get(team);
  if (keys === undefined) {
    keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", team));
    keySets.set(team, keys);
  }
  return keys;
}
