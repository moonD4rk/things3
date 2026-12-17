import { nonEmpty } from "../../core/text.ts";

export { ThingsAccount } from "./account.ts";

const accountName = "account";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    const spike = pathname.startsWith("/spike/") && env.THINGS_SPIKE === "1";
    if (pathname !== "/mcp" && !spike) return notFound();
    const refusal = await refuse(request, env);
    if (refusal !== undefined) return refusal;
    const account = ctx.exports.ThingsAccount.getByName(accountName);
    if (pathname === "/mcp") return account.fetch(request);
    if (pathname === "/spike/sync") return Response.json(await account.sync());
    if (pathname === "/spike/stats") return Response.json(await account.stats());
    return notFound();
  },
} satisfies ExportedHandler<Cloudflare.Env>;

// A shared bearer token guards every route until the deployment RFC settles how users sign in.
async function refuse(request: Request, env: Cloudflare.Env): Promise<Response | undefined> {
  const token = env.THINGS_MCP_TOKEN;
  if (!nonEmpty(token)) return notFound();
  if (await bearerMatches(request, token)) return undefined;
  return new Response("Unauthorized\n", {
    status: 401,
    headers: { "WWW-Authenticate": 'Bearer realm="things3"' },
  });
}

async function bearerMatches(request: Request, token: string): Promise<boolean> {
  const header = request.headers.get("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  // Digests have equal lengths, so the comparison leaks neither the token nor its length.
  const [givenDigest, tokenDigest] = await Promise.all([digest(given), digest(token)]);
  return crypto.subtle.timingSafeEqual(givenDigest, tokenDigest);
}

function digest(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

function notFound(): Response {
  return new Response("Not found\n", { status: 404 });
}
