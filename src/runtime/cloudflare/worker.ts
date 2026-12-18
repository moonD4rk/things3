import { nonEmpty } from "../../core/text.ts";
import { accessHeader } from "./account.ts";
import type { Access } from "./account.ts";

export { ThingsAccount } from "./account.ts";

const accountName = "account";

interface Grant {
  readonly token: string;
  readonly access: Access;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (new URL(request.url).pathname !== "/mcp") return notFound();
    const grants = grantsOf(env);
    if (grants.length === 0) return notFound();
    const access = await accessOf(request, grants);
    if (access === undefined) {
      return new Response("Unauthorized\n", {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer realm="things3"' },
      });
    }
    const headers = new Headers(request.headers);
    headers.set(accessHeader, access);
    const account = ctx.exports.ThingsAccount.getByName(accountName);
    return account.fetch(new Request(request, { headers }));
  },
} satisfies ExportedHandler<Cloudflare.Env>;

function grantsOf(env: Cloudflare.Env): Grant[] {
  const grants: Grant[] = [];
  // The read token comes first, so one equal to the full token grants only the reads.
  if (nonEmpty(env.THINGS_MCP_READ_TOKEN)) {
    grants.push({ token: env.THINGS_MCP_READ_TOKEN, access: "read" });
  }
  if (nonEmpty(env.THINGS_MCP_TOKEN)) grants.push({ token: env.THINGS_MCP_TOKEN, access: "full" });
  return grants;
}

async function accessOf(request: Request, grants: readonly Grant[]): Promise<Access | undefined> {
  const header = request.headers.get("Authorization") ?? "";
  const given = await digest(header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "");
  for (const grant of grants) {
    // Digests have equal lengths, so the comparison leaks neither the token nor its length.
    if (crypto.subtle.timingSafeEqual(given, await digest(grant.token))) return grant.access;
  }
  return undefined;
}

function digest(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

function notFound(): Response {
  return new Response("Not found\n", { status: 404 });
}
