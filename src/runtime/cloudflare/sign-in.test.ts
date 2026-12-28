import { exports } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { assertionHeader } from "./sign-in.ts";

const endpoint = "https://example.com/mcp";
const team = "https://team.example.com";
const audience = "test-audience";

const signing = await generateKeyPair("RS256");
const stranger = await generateKeyPair("RS256");
const publicKey = { ...(await exportJWK(signing.publicKey)), kid: "current", alg: "RS256" };

interface Claims {
  readonly issuer?: string;
  readonly audience?: string;
  readonly expires?: string;
  readonly key?: CryptoKey;
}

function assertion(claims: Claims = {}): Promise<string> {
  return new SignJWT({ email: "owner@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: "current" })
    .setIssuedAt()
    .setIssuer(claims.issuer ?? team)
    .setAudience(claims.audience ?? audience)
    .setExpirationTime(claims.expires ?? "5 minutes")
    .sign(claims.key ?? signing.privateKey);
}

function post(headers: Record<string, string>): Promise<Response> {
  return exports.default.fetch(new Request(endpoint, { method: "POST", headers, body: "{}" }));
}

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const { url } = new Request(input);
    const answer =
      url === `${team}/cdn-cgi/access/certs`
        ? Response.json({ keys: [publicKey] })
        : new Response("nothing else is asked for", { status: 599 });
    return Promise.resolve(answer);
  });
});

describe("a caller Cloudflare Access signed in", () => {
  it("gets every tool without a token", async () => {
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      fetch: (url, init) => exports.default.fetch(new Request(url, init)),
      requestInit: { headers: { [assertionHeader]: await assertion() } },
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    await client.close();
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["search", "add_todo"]));
  });

  it.for([
    { name: "for another application", claims: { audience: "another" } },
    { name: "by another team", claims: { issuer: "https://other.example.com" } },
    { name: "that has expired", claims: { expires: "-1 minute" } },
    { name: "with another key", claims: { key: stranger.privateKey } },
  ])("is refused with an assertion made $name", async ({ claims }) => {
    const response = await post({ [assertionHeader]: await assertion(claims) });
    expect(response.status).toBe(401);
  });

  it("is refused with something that is not an assertion", async () => {
    const response = await post({ [assertionHeader]: "forged", "things3-access": "full" });
    expect(response.status).toBe(401);
  });
});
