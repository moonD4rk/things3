export { ThingsAccount } from "./account.ts";

const accountName = "account";

export default {
  async fetch(request, env): Promise<Response> {
    if (env.THINGS_SPIKE !== "1") return new Response("Not found", { status: 404 });
    const account = env.ACCOUNT.getByName(accountName);
    switch (new URL(request.url).pathname) {
      case "/spike/sync":
        return Response.json(await account.sync());
      case "/spike/stats":
        return Response.json(await account.stats());
      default:
        return new Response("Not found", { status: 404 });
    }
  },
} satisfies ExportedHandler<Cloudflare.Env>;
