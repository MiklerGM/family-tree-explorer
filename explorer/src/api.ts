// Gramps Web API client. Only the reads the graph needs.
// Requests go through the Vite proxy, so the browser stays on one origin.

export interface MediaRef { ref: string }
export interface GrampsName {
  type?: string;
  surname_list?: { surname: string }[];
}
export interface Person {
  handle: string;
  gramps_id: string;
  family_list: string[];
  parent_family_list: string[];
  media_list: MediaRef[];
  alternate_names?: GrampsName[];
  profile?: {
    name_display?: string;
    name_given?: string;
    name_surname?: string;
    sex?: string;
    birth?: Dated;
    death?: Dated;
  };
}
interface Dated { date?: string }

export interface ChildRef { ref: string; frel: string; mrel: string }
export interface Family {
  handle: string;
  gramps_id: string;
  father_handle: string | null;
  mother_handle: string | null;
  child_ref_list: ChildRef[];
  type: string;
}

let token: string | null = null;

export async function login(username: string, password: string): Promise<void> {
  const r = await fetch("/api/token/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!r.ok) throw new Error(`login failed: HTTP ${r.status}`);
  token = (await r.json()).access_token;
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  if (!token) throw new Error("not authenticated");
  const r = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  const total = r.headers.get("X-Total-Count");
  const body = (await r.json()) as T[];
  // Without `page` the server returns everything and ignores pagesize; this
  // guard is here so a future server-side change cannot silently truncate the
  // graph into "the first page looks like the whole database".
  if (total !== null && Number(total) !== body.length) {
    throw new Error(`${path}: got ${body.length} of ${total}; pagination changed`);
  }
  return body;
}

export const fetchPeople = (signal?: AbortSignal) =>
  get<Person>(
    "/api/people/?keys=handle,gramps_id,family_list,parent_family_list,media_list," +
      "alternate_names,profile&profile=self",
    signal,
  );

// Thumbnails are loaded by <img>, which cannot send an Authorization header, so
// the token goes in the query string. It stays in memory and in the request URL;
// it is never written to the bundle or to the page address.
export function thumbUrl(mediaHandle: string, size: number): string {
  return `/api/media/${mediaHandle}/thumbnail/${size}?square=1&jwt=${encodeURIComponent(token ?? "")}`;
}

export const fetchFamilies = (signal?: AbortSignal) =>
  get<Family>(
    "/api/families/?keys=handle,gramps_id,father_handle,mother_handle,child_ref_list,type",
    signal,
  );
