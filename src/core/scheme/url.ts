/** listIds maps the lists open can show to the URL scheme's built-in list identifiers. */
export const listIds = {
  inbox: "inbox",
  today: "today",
  upcoming: "upcoming",
  anytime: "anytime",
  someday: "someday",
  logbook: "logbook",
  deadlines: "deadlines",
  projects: "all-projects",
} satisfies Record<string, string>;

/** ListName names a list open can show. */
export type ListName = keyof typeof listIds;

/** showUrl builds a things:///show URL for an item identifier or a built-in list identifier. */
export function showUrl(id: string): string {
  return `things:///show?${encodeQuery({ id })}`;
}

/** searchUrl builds a things:///search URL that runs the app's full-text search. */
export function searchUrl(query: string): string {
  return query === "" ? "things:///search" : `things:///search?${encodeQuery({ query })}`;
}

/** encodeQuery encodes parameters as the Go builders did: sorted by key, spaces as %20, !'()* escaped. */
export function encodeQuery(params: Readonly<Record<string, string>>): string {
  return Object.keys(params)
    .toSorted()
    .map((key) => `${escape(key)}=${escape(params[key] ?? "")}`)
    .join("&");
}

function escape(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
