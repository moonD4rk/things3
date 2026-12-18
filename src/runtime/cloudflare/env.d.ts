// Optional settings stay out of cloudflare.config.ts, where a declared secret is a required one.
declare namespace Cloudflare {
  interface Env {
    THINGS_MCP_READ_TOKEN?: string;
    THINGS_WRITES?: string;
  }
}
