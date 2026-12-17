import type { ThingsAccount } from "./account.ts";
import type * as worker from "./worker.ts";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof worker;
      durableNamespaces: "ThingsAccount";
    }

    interface Env {
      ACCOUNT: DurableObjectNamespace<ThingsAccount>;
      THINGS_EMAIL?: string;
      THINGS_PASSWORD?: string;
      THINGS_SPIKE?: string;
      THINGS_TIMEZONE?: string;
      THINGS_MCP_TOKEN?: string;
      THINGS_WRITES?: string;
    }
  }
}
