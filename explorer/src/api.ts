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
  event_ref_list: EventRef[];
  person_ref_list: PersonRef[];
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

export interface EventRef { ref: string }

export interface PersonRef { ref: string; rel: string }

export interface GrampsEvent {
  handle: string;
  gramps_id: string;
  type: string;
  description: string;
  place: string | null;
  media_list: MediaRef[];
  date: { text?: string; sortval?: number; year?: number; dateval?: number[] };
}

export interface GrampsMedia {
  handle: string;
  gramps_id: string;
  desc: string;
}

export interface GrampsPlace {
  handle: string;
  name: { value: string };
}

export interface ChildRef { ref: string; frel: string; mrel: string }
export interface Family {
  handle: string;
  gramps_id: string;
  father_handle: string | null;
  mother_handle: string | null;
  child_ref_list: ChildRef[];
  event_ref_list: EventRef[];
  type: string;
}

// The access token lives 15 minutes and is also embedded in thumbnail URLs, so
// it is refreshed well before it expires or images start failing mid-session.
// Only the refresh token is persisted: it is no less powerful here, since this
// server issues it without an expiry, but it does not reveal the password
// itself — and a password is the thing people reuse elsewhere.
const STORE_KEY = "grampsweb.refresh";
const REFRESH_EVERY = 10 * 60 * 1000;

let token: string | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;

/** localStorage throws in private windows and when site data is blocked. */
function store(value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, value);
  } catch { /* the session simply will not survive a reload */ }
}
function stored(): string | null {
  try { return localStorage.getItem(STORE_KEY); } catch { return null; }
}

export const hasStoredSession = () => stored() !== null;

function scheduleRefresh(): void {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => { void refresh(); }, REFRESH_EVERY);
}

async function refresh(): Promise<boolean> {
  const rt = stored();
  if (!rt) return false;
  const r = await fetch("/api/token/refresh/", {
    method: "POST",
    headers: { Authorization: `Bearer ${rt}` },
  });
  if (!r.ok) { store(null); return false; }
  token = (await r.json()).access_token;
  return true;
}

export async function login(username: string, password: string): Promise<void> {
  const r = await fetch("/api/token/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!r.ok) throw new Error(`login failed: HTTP ${r.status}`);
  const body = await r.json();
  token = body.access_token;
  if (body.refresh_token) store(body.refresh_token);
  scheduleRefresh();
}

/** Resumes a stored session without asking for the password again. */
export async function resume(): Promise<boolean> {
  const ok = await refresh();
  if (ok) scheduleRefresh();
  return ok;
}

export function logout(): void {
  token = null;
  store(null);
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  if (!token) throw new Error("not authenticated");
  let r = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal });
  // A tab left open past the access token's lifetime gets one retry rather than
  // an error the user has to resolve by reloading.
  if (r.status === 401 && (await refresh())) {
    r = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal });
  }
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
      "event_ref_list,person_ref_list,alternate_names,profile&profile=self",
    signal,
  );

export const fetchEvents = (signal?: AbortSignal) =>
  get<GrampsEvent>(
    "/api/events/?keys=handle,gramps_id,type,description,place,date,media_list", signal);

export const fetchMedia = (signal?: AbortSignal) =>
  get<GrampsMedia>("/api/media/?keys=handle,gramps_id,desc", signal);

export const fetchPlaces = (signal?: AbortSignal) =>
  get<GrampsPlace>("/api/places/?keys=handle,name", signal);

// Thumbnails are loaded by <img>, which cannot send an Authorization header, so
// the token goes in the query string. It stays in memory and in the request URL;
// it is never written to the bundle or to the page address.
export function thumbUrl(mediaHandle: string, size: number): string {
  return `/api/media/${mediaHandle}/thumbnail/${size}?square=1&jwt=${encodeURIComponent(token ?? "")}`;
}

/** The original file, for looking at a photograph rather than recognising it. */
export function fileUrl(mediaHandle: string): string {
  return `/api/media/${mediaHandle}/file?jwt=${encodeURIComponent(token ?? "")}`;
}

export const fetchFamilies = (signal?: AbortSignal) =>
  get<Family>(
    "/api/families/?keys=handle,gramps_id,father_handle,mother_handle,child_ref_list," +
      "event_ref_list,type",
    signal,
  );
