// cloudflare.config.ts declares no secret: a declared one is required, and a first deploy without it fails.
declare namespace Cloudflare {
  interface Env {
    THINGS_EMAIL?: string;
    THINGS_PASSWORD?: string;
    THINGS_TIMEZONE?: string;
    THINGS_MCP_TOKEN?: string;
    THINGS_MCP_READ_TOKEN?: string;
    THINGS_ACCESS_TEAM?: string;
    THINGS_ACCESS_AUD?: string;
    THINGS_WRITES?: string;
  }
}
