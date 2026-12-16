/** clientIdentity is how requests present themselves: the Mac app build this client was validated against. */
export const clientIdentity = {
  userAgent: "ThingsMac/32500508",
  appId: "com.culturedcode.ThingsMac",
  schema: 301,
  info: {
    dm: "Mac14,2",
    lr: "US",
    nf: true,
    nk: true,
    nn: "ThingsMac",
    nv: "32500508",
    on: "macOS",
    ov: "27.3.0",
    pl: "en-US",
    ul: "en-Latn-US",
  },
} as const;

/** clientHeaders returns the headers every request carries; appInstanceId names this installation. */
export function clientHeaders(appInstanceId: string): Record<string, string> {
  return {
    Accept: "application/json",
    "Accept-Charset": "UTF-8",
    "User-Agent": clientIdentity.userAgent,
    "things-client-info": btoa(JSON.stringify(clientIdentity.info)),
    "App-Id": clientIdentity.appId,
    "App-Instance-Id": appInstanceId,
    Schema: String(clientIdentity.schema),
  };
}
