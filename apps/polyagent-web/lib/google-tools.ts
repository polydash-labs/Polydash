/**
 * Gmail + Google Drive + Google Calendar read-only tools, server side.
 *
 * The web app never stores a Google token: the broker returns tokens to
 * the desktop only, and to a web-chat tab only in that tab's memory
 * (see lib/google-connect.ts — never localStorage, a cookie, or a
 * database). This module executes one read-only Google call with a
 * token the caller supplies per request (Authorization: Bearer), and
 * the token is never written to a log, a cookie, or a database.
 *
 * POST /api/google/tools calls handleGoogleTool below. Hosted chat
 * (/chat) offers these tools on a turn only while the user holds a
 * Google connection in that tab (see chat-client.tsx) — the defs ride
 * along with the Polypad defs and the page routes each call here.
 * The desktop app calls the same Google APIs directly from its own
 * copy of these tools (apps/polyagent-desktop/src/lib/google.ts).
 *
 * Hosted Google in web chat is flag-gated: POLYAGENT_HOSTED_GOOGLE_
 * ENABLED must be exactly "1" or the route refuses with 503 and the
 * chat page hides the Google panel entirely. The flag defaults OFF:
 * browser-held Google tokens (even memory-only) are a posture
 * decision for the operator — see README "Hosted Google tools in web chat".
 * Enabling the flag does NOT store a token on the server: it only
 * lets a tab that already holds the user's own token use this route.
 * A server-side token store would be a separate build, not this flag.
 */
export const GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
export const DRIVE_API = "https://www.googleapis.com/drive/v3";
export const CALENDAR_API = "https://www.googleapis.com/calendar/v3";

/** Largest file body returned to the caller, in characters. */
export const MAX_TEXT_CHARS = 100_000;

export interface GoogleToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint: boolean;
}

export const GOOGLE_TOOLS: GoogleToolDef[] = [
  {
    name: "gmail_search",
    description: "Search Gmail (read-only). Returns matching messages with id, subject, from, and date. Use Gmail search syntax, e.g. 'from:boss@example.com subject:invoice'.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Gmail search query." },
        maxResults: { type: "number", description: "How many messages to return (1-25, default 10)." },
      },
      required: ["query"],
    },
    readOnlyHint: true,
  },
  {
    name: "gmail_read_message",
    description: "Read one Gmail message (read-only). Returns subject, from, to, date, and the plain-text body.",
    inputSchema: {
      type: "object",
      properties: {
        messageId: { type: "string", description: "The Gmail message id from gmail_search." },
      },
      required: ["messageId"],
    },
    readOnlyHint: true,
  },
  {
    name: "gmail_list_labels",
    description: "List the user's Gmail labels (read-only).",
    inputSchema: { type: "object", properties: {} },
    readOnlyHint: true,
  },
  {
    name: "drive_list_files",
    description: "List files in Google Drive (read-only). Returns id, name, type, size, and last-modified time, newest first. An optional query filters by the Drive search language, e.g. \"name contains 'budget'\".",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional Drive search query (the q parameter)." },
        pageSize: { type: "number", description: "How many files to return (1-50, default 20)." },
      },
    },
    readOnlyHint: true,
  },
  {
    name: "drive_read_file",
    description: "Read one Google Drive file (read-only). Returns metadata plus the text for text files and Google Docs/Sheets/Slides. Binary or large files return metadata only, and say so.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "The Drive file id from drive_list_files." },
      },
      required: ["fileId"],
    },
    readOnlyHint: true,
  },
  {
    name: "calendar_list_events",
    description: "List upcoming Google Calendar events (read-only). Returns id, title, start, end, location, and description, soonest first. Optional timeMin/timeMax bound the window (RFC 3339, e.g. '2026-12-08T00:00:00-08:00'); without them it lists from now.",
    inputSchema: {
      type: "object",
      properties: {
        calendarId: { type: "string", description: "Calendar id, default 'primary'." },
        timeMin: { type: "string", description: "Earliest start (RFC 3339). Default: now." },
        timeMax: { type: "string", description: "Latest start (RFC 3339)." },
        maxResults: { type: "number", description: "How many events to return (1-50, default 10)." },
      },
    },
    readOnlyHint: true,
  },
  {
    name: "calendar_search_events",
    description: "Search Google Calendar events by text (read-only). Searches titles, descriptions, and locations. Returns id, title, start, end, and location.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to search for, e.g. 'dentist'." },
        calendarId: { type: "string", description: "Calendar id, default 'primary'." },
        maxResults: { type: "number", description: "How many events to return (1-50, default 10)." },
      },
      required: ["query"],
    },
    readOnlyHint: true,
  },
  {
    name: "calendar_read_event",
    description: "Read one Google Calendar event in full (read-only). Returns title, start, end, location, description, attendees, and the event link.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "The event id from calendar_list_events or calendar_search_events." },
        calendarId: { type: "string", description: "Calendar id, default 'primary'." },
      },
      required: ["eventId"],
    },
    readOnlyHint: true,
  },
];

export const GOOGLE_TOOL_NAMES = new Set(GOOGLE_TOOLS.map((tool) => tool.name));

export function isGoogleTool(name: string): boolean {
  return GOOGLE_TOOL_NAMES.has(name);
}

/**
 * Flag gate for hosted Google tools in web chat. The env var must be
 * exactly "1"; anything else (including unset) means OFF. See the
 * module header: OFF hides the whole feature, ON still stores no
 * token on the server.
 */
export const HOSTED_GOOGLE_FLAG = "POLYAGENT_HOSTED_GOOGLE_ENABLED";

export function hostedGoogleEnabled(env: Record<string, string | undefined>): boolean {
  return env[HOSTED_GOOGLE_FLAG] === "1";
}

/** True when a tool-result string is the 401 "sign in again" failure
 *  (googleErrorText's 401 text). The chat page uses it — via the
 *  route's authExpired field — to refresh once, then ask the user to
 *  reconnect instead of retrying a dead token forever. */
export function isGoogleAuthExpiredText(text: string): boolean {
  return text.includes("rejected the sign-in (401)");
}

export interface GoogleHostedToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/**
 * The read-only Google tools web chat offers the model on a hosted
 * turn — the same eight the desktop offers, in the stream route's
 * function-tool shape. The chat page sends these only while the user
 * holds a Google connection in that tab; the route only executes the
 * tools listed here, so the client must never send anything else.
 * No write tool exists anywhere in the catalogue.
 */
export const GOOGLE_HOSTED_TOOL_DEFS: GoogleHostedToolDef[] = GOOGLE_TOOLS.map((tool) => ({
  name: tool.name,
  description: tool.description,
  input_schema: tool.inputSchema,
}));

/** The quick-action chips above the composer, shown only while Google is connected. */
export const GOOGLE_HOSTED_QUICK_ACTIONS: Array<{ label: string; example: string }> = [
  { label: "Check my email", example: "What emails came in today?" },
  { label: "What's on my calendar?", example: "What's on my calendar this week?" },
  { label: "Find a file in Drive", example: "Find my budget spreadsheet in Drive." },
];

/**
 * The system-prompt block that makes the Google tools first-class in
 * chat, in plain words. Only appended while the user is connected:
 * the model must never be told about tools it cannot run. Read-only
 * is stated twice — once for the model, once for the user reading
 * the reply — because a chat that can read email must never imply
 * it can send it.
 */
export function googleHostedPrompt(): string {
  return [
    "Google tools — read-only Gmail, Drive, and Calendar for this user. Offer them by name when the user asks in plain words:",
    "- Check email (gmail_search, gmail_read_message, gmail_list_labels): search their inbox and read one message, with subject, sender, and date. Use Gmail search syntax, e.g. 'from:boss@example.com subject:invoice'.",
    "- Find files (drive_list_files, drive_read_file): list Drive files newest first and read the text of a text file or a Google Doc, Sheet, or Slide. Binary files return details only.",
    "- Calendar (calendar_list_events, calendar_search_events, calendar_read_event): list upcoming events soonest first, search events by text, or read one event in full with attendees.",
    "These tools only read. They cannot send, delete, share, upload, create, or change anything in Gmail, Drive, or Calendar — never say they did, and when the user asks for a write, say plainly that hosted chat can only read Google and the change waits for them to make it in Gmail, Drive, or Calendar themselves.",
    "After a Google tool runs, show what matters in your reply — the subject and sender for email, the file name for Drive, the time and place for events — and only numbers and facts the tool result actually gave you. Never invent a message, a file, or an event.",
    "If a Google tool says the sign-in expired, tell the user to reconnect Google above and stop — do not retry the same call.",
  ].join("\n");
}

export class GoogleApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "GoogleApiError";
    this.status = status;
  }
}

type FetchImpl = typeof fetch;

async function apiGet(url: string, accessToken: string, fetchImpl: FetchImpl): Promise<unknown> {
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
  return readJsonResponse(response, url);
}

async function readJsonResponse(response: Response, url: string): Promise<unknown> {
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const detail = (payload.error as { message?: string } | undefined)?.message;
    throw new GoogleApiError(response.status, googleErrorText(response.status, detail, url));
  }
  return payload;
}

/** Plain-language failure for a Google call. A 401 means the token is dead. */
export function googleErrorText(status: number, detail: string | undefined, url: string): string {
  const what = url.includes("gmail.googleapis.com")
    ? "Gmail"
    : url.includes("googleapis.com/drive")
      ? "Drive"
      : url.includes("googleapis.com/calendar")
        ? "Calendar"
        : "Google";
  if (status === 401) return `${what} rejected the sign-in (401). Sign in again.`;
  if (status === 403) return `${what} refused this request (403): ${detail ?? "the account may not have access."}`;
  if (status === 404) return `That ${what} item was not found (404).`;
  if (status === 429) return `${what} is rate-limiting requests (429). Try again shortly.`;
  return `${what} returned ${status}${detail ? `: ${detail}` : "."}`;
}

function base64UrlDecode(data: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function headerOf(headers: Array<{ name?: string; value?: string }>, name: string): string {
  return headers.find((header) => header.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}

/** Prefer a text/plain part; fall back to text/html with tags stripped. */
export function gmailBodyText(payload: { body?: { data?: string }; parts?: GmailPart[] }): string {
  const texts: string[] = [];
  const html: string[] = [];
  const walk = (part: GmailPart) => {
    const data = part.body?.data;
    if (data) {
      if (part.mimeType === "text/plain") texts.push(base64UrlDecode(data));
      else if (part.mimeType === "text/html") html.push(base64UrlDecode(data));
    }
    for (const child of part.parts ?? []) walk(child);
  };
  if (payload.body?.data) texts.push(base64UrlDecode(payload.body.data));
  for (const part of payload.parts ?? []) walk(part);
  if (texts.length > 0) return texts.join("\n");
  if (html.length > 0) {
    return html
      .join("\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();
  }
  return "";
}

function messageSummary(message: Record<string, unknown>): Record<string, unknown> {
  const payload = (message.payload ?? {}) as { headers?: Array<{ name?: string; value?: string }> };
  const headers = payload.headers ?? [];
  return {
    id: message.id,
    threadId: message.threadId,
    subject: headerOf(headers, "Subject"),
    from: headerOf(headers, "From"),
    to: headerOf(headers, "To"),
    date: headerOf(headers, "Date"),
    snippet: typeof message.snippet === "string" ? message.snippet : "",
  };
}

function argString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function argCount(args: Record<string, unknown>, key: string, fallback: number, max: number): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(1, Math.floor(value)), max);
}

async function gmailSearch(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const query = argString(args, "query");
  if (!query) return "Give gmail_search a query, e.g. 'from:boss@example.com'.";
  if (query.length > 500) return "That Gmail query is too long (500 characters max).";
  const maxResults = argCount(args, "maxResults", 10, 25);
  const list = (await apiGet(
    `${GMAIL_API}/users/me/messages?q=${encodeURIComponent(query)}&maxResults=${maxResults}`,
    accessToken,
    fetchImpl,
  )) as { messages?: Array<{ id?: string }> };
  const ids = (list.messages ?? []).map((message) => message.id).filter((id): id is string => typeof id === "string");
  if (ids.length === 0) return JSON.stringify({ query, messages: [], note: "No messages matched." });
  const detailed = await Promise.all(
    ids.map(async (id) => {
      const full = (await apiGet(
        `${GMAIL_API}/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date`,
        accessToken,
        fetchImpl,
      )) as Record<string, unknown>;
      return messageSummary(full);
    }),
  );
  return JSON.stringify({ query, messages: detailed }, null, 2);
}

async function gmailReadMessage(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const messageId = argString(args, "messageId");
  if (!messageId) return "Give gmail_read_message a messageId from gmail_search.";
  const message = (await apiGet(`${GMAIL_API}/users/me/messages/${encodeURIComponent(messageId)}?format=full`, accessToken, fetchImpl)) as Record<string, unknown>;
  const summary = messageSummary(message);
  const body = gmailBodyText((message.payload ?? {}) as { body?: { data?: string }; parts?: GmailPart[] });
  const clipped = body.length > MAX_TEXT_CHARS;
  return JSON.stringify(
    {
      ...summary,
      body: clipped ? `${body.slice(0, MAX_TEXT_CHARS)}\n…(message body cut at ${MAX_TEXT_CHARS} characters)` : body,
    },
    null,
    2,
  );
}

async function gmailListLabels(accessToken: string, fetchImpl: FetchImpl): Promise<string> {
  const list = (await apiGet(`${GMAIL_API}/users/me/labels`, accessToken, fetchImpl)) as {
    labels?: Array<{ id?: string; name?: string; type?: string }>;
  };
  return JSON.stringify(
    {
      labels: (list.labels ?? []).map((label) => ({ id: label.id, name: label.name, type: label.type })),
    },
    null,
    2,
  );
}

async function driveListFiles(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const query = argString(args, "query");
  if (query.length > 500) return "That Drive query is too long (500 characters max).";
  const pageSize = argCount(args, "pageSize", 20, 50);
  const params = new URLSearchParams({
    pageSize: String(pageSize),
    orderBy: "modifiedTime desc",
    fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime)",
  });
  if (query) params.set("q", query);
  const list = (await apiGet(`${DRIVE_API}/files?${params.toString()}`, accessToken, fetchImpl)) as {
    files?: Array<{ id?: string; name?: string; mimeType?: string; size?: string; modifiedTime?: string }>;
    nextPageToken?: string;
  };
  return JSON.stringify(
    {
      files: (list.files ?? []).map((file) => ({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size ? Number(file.size) : undefined,
        modifiedTime: file.modifiedTime,
      })),
      nextPageToken: list.nextPageToken,
    },
    null,
    2,
  );
}

/** Google Workspace types export as text; plain text types download as-is. */
export const DRIVE_EXPORT_MIME: Record<string, string> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.spreadsheet": "text/csv",
  "application/vnd.google-apps.presentation": "text/plain",
};

function isTextMime(mimeType: string): boolean {
  return (
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "application/xml" ||
    mimeType === "application/javascript" ||
    mimeType === "application/x-yaml" ||
    mimeType === "application/yaml"
  );
}

async function driveReadFile(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const fileId = argString(args, "fileId");
  if (!fileId) return "Give drive_read_file a fileId from drive_list_files.";
  const meta = (await apiGet(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,modifiedTime,description`,
    accessToken,
    fetchImpl,
  )) as { id?: string; name?: string; mimeType?: string; size?: string; modifiedTime?: string; description?: string };
  const mimeType = meta.mimeType ?? "";
  const size = meta.size ? Number(meta.size) : undefined;
  const file = {
    id: meta.id,
    name: meta.name,
    mimeType,
    size,
    modifiedTime: meta.modifiedTime,
    description: meta.description,
  };
  const exportMime = DRIVE_EXPORT_MIME[mimeType];
  if (!exportMime && !isTextMime(mimeType)) {
    return JSON.stringify(
      { ...file, content: null, note: `This is a ${mimeType || "binary"} file, so only its details are shown — Drive files are read-only here, and non-text files are not downloaded.` },
      null,
      2,
    );
  }
  if (size !== undefined && size > MAX_TEXT_CHARS) {
    return JSON.stringify(
      { ...file, content: null, note: `This file is ${size} bytes, over the ${MAX_TEXT_CHARS}-character read limit, so only its details are shown.` },
      null,
      2,
    );
  }
  const url = exportMime
    ? `${DRIVE_API}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`
    : `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`;
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) {
    let detail: string | undefined;
    try {
      const payload = (await response.json()) as { error?: { message?: string } };
      detail = payload.error?.message;
    } catch {
      detail = undefined;
    }
    throw new GoogleApiError(response.status, googleErrorText(response.status, detail, url));
  }
  const text = await response.text();
  const clipped = text.length > MAX_TEXT_CHARS;
  return JSON.stringify(
    {
      ...file,
      content: clipped ? `${text.slice(0, MAX_TEXT_CHARS)}\n…(file cut at ${MAX_TEXT_CHARS} characters)` : text,
    },
    null,
    2,
  );
}

function calendarIdOf(args: Record<string, unknown>): string {
  const id = argString(args, "calendarId");
  return id || "primary";
}

interface CalendarEventItem {
  id?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: Array<{ email?: string; displayName?: string; responseStatus?: string }>;
}

function eventSummary(event: CalendarEventItem): Record<string, unknown> {
  return {
    id: event.id,
    title: event.summary,
    start: event.start?.dateTime ?? event.start?.date,
    end: event.end?.dateTime ?? event.end?.date,
    location: event.location,
    description: event.description,
    htmlLink: event.htmlLink,
  };
}

async function calendarListEvents(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const maxResults = argCount(args, "maxResults", 10, 50);
  const params = new URLSearchParams({
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: String(maxResults),
    timeMin: argString(args, "timeMin") || new Date().toISOString(),
  });
  const timeMax = argString(args, "timeMax");
  if (timeMax) params.set("timeMax", timeMax);
  const list = (await apiGet(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarIdOf(args))}/events?${params.toString()}`,
    accessToken,
    fetchImpl,
  )) as { items?: CalendarEventItem[] };
  const events = (list.items ?? []).map(eventSummary);
  if (events.length === 0) return JSON.stringify({ events: [], note: "No upcoming events in that window." });
  return JSON.stringify({ events }, null, 2);
}

async function calendarSearchEvents(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const query = argString(args, "query");
  if (!query) return "Give calendar_search_events a query, e.g. 'dentist'.";
  if (query.length > 500) return "That Calendar query is too long (500 characters max).";
  const maxResults = argCount(args, "maxResults", 10, 50);
  const params = new URLSearchParams({
    q: query,
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: String(maxResults),
  });
  const list = (await apiGet(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarIdOf(args))}/events?${params.toString()}`,
    accessToken,
    fetchImpl,
  )) as { items?: CalendarEventItem[] };
  const events = (list.items ?? []).map(eventSummary);
  if (events.length === 0) return JSON.stringify({ query, events: [], note: "No events matched." });
  return JSON.stringify({ query, events }, null, 2);
}

async function calendarReadEvent(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const eventId = argString(args, "eventId");
  if (!eventId) return "Give calendar_read_event an eventId from calendar_list_events or calendar_search_events.";
  const event = (await apiGet(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarIdOf(args))}/events/${encodeURIComponent(eventId)}`,
    accessToken,
    fetchImpl,
  )) as CalendarEventItem;
  return JSON.stringify(
    {
      ...eventSummary(event),
      attendees: (event.attendees ?? []).map((person) => ({ email: person.email, name: person.displayName, status: person.responseStatus })),
    },
    null,
    2,
  );
}

/**
 * Run one Gmail/Drive tool and return its result as a string.
 * Unknown tools and Google failures come back as plain text, never thrown.
 */
export async function executeGoogleTool(
  name: string,
  args: Record<string, unknown>,
  accessToken: string,
  fetchImpl: FetchImpl = fetch,
): Promise<string> {
  if (!accessToken) return "No Google token was supplied.";
  try {
    switch (name) {
      case "gmail_search":
        return await gmailSearch(accessToken, args, fetchImpl);
      case "gmail_read_message":
        return await gmailReadMessage(accessToken, args, fetchImpl);
      case "gmail_list_labels":
        return await gmailListLabels(accessToken, fetchImpl);
      case "drive_list_files":
        return await driveListFiles(accessToken, args, fetchImpl);
      case "drive_read_file":
        return await driveReadFile(accessToken, args, fetchImpl);
      case "calendar_list_events":
        return await calendarListEvents(accessToken, args, fetchImpl);
      case "calendar_search_events":
        return await calendarSearchEvents(accessToken, args, fetchImpl);
      case "calendar_read_event":
        return await calendarReadEvent(accessToken, args, fetchImpl);
      default:
        return `Unknown Google tool ${name}.`;
    }
  } catch (error) {
    if (error instanceof GoogleApiError) return error.message;
    return error instanceof Error ? error.message : "The Google request failed.";
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

/**
 * POST /api/google/tools — one read-only Gmail/Drive/Calendar call.
 * Body: { tool: "gmail_search" | ..., arguments: {...} }.
 * The caller's Google access token comes in as Authorization: Bearer and
 * is used for that one call only — it is never stored or logged.
 * The tool name is checked against the read-only allowlist first, so no
 * other Google endpoint is reachable through this route.
 *
 * Flag-gated: env must have POLYAGENT_HOSTED_GOOGLE_ENABLED=1, or the
 * route refuses with 503 and runs nothing. The route is the execution
 * path for hosted web chat, so OFF means the whole feature is off.
 * The reply carries authExpired: true when the tool result is the
 * 401 sign-in-again failure, so the chat page can refresh once and
 * then ask the user to reconnect instead of retrying a dead token.
 */
export async function handleGoogleTool(
  request: Request,
  fetchImpl: FetchImpl = fetch,
  env: Record<string, string | undefined> = {},
): Promise<Response> {
  if (!hostedGoogleEnabled(env)) {
    return json({ status: "not_enabled", error: "Google tools in hosted chat are not turned on yet. Google sign-in works in the Polyagent desktop app." }, 503);
  }
  const auth = request.headers.get("authorization") ?? "";
  const accessToken = /^Bearer\s+(.+)$/.exec(auth)?.[1]?.trim() ?? "";
  if (!accessToken) return json({ error: "Send your Google access token as Authorization: Bearer. It is used for this one call only." }, 401);
  const body = await readBody(request);
  const tool = typeof body.tool === "string" ? body.tool : "";
  if (!isGoogleTool(tool)) {
    return json({ error: `Unknown Google tool ${tool || "(missing)"}. Read-only tools: ${GOOGLE_TOOLS.map((item) => item.name).join(", ")}.` }, 400);
  }
  const args = body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
    ? (body.arguments as Record<string, unknown>)
    : {};
  const result = await executeGoogleTool(tool, args, accessToken, fetchImpl);
  // Successful tool calls return JSON; validation and Google failures
  // return plain text — pass either through without crashing the parse.
  let parsed: unknown = result;
  try {
    parsed = JSON.parse(result);
  } catch {
    parsed = result;
  }
  const authExpired = isGoogleAuthExpiredText(result);
  return json({ ok: true, tool, result: parsed, ...(authExpired ? { authExpired: true } : {}) });
}
