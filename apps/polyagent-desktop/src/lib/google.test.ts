import { describe, expect, it } from "vitest";
import {
  CALENDAR_TOOLS,
  DRIVE_TOOLS,
  GMAIL_TOOLS,
  executeGoogleTool,
  gmailBodyText,
  googleErrorText,
  googleToolsFor,
  isGoogleServerId,
  isGoogleTool,
} from "./google";

function b64(text: string): string {
  return Buffer.from(text, "utf-8").toString("base64url");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
}

const TOKEN = "ya29.test-token";

describe("google tool catalog", () => {
  it("offers Gmail, Drive, and Calendar tools, all marked read-only", () => {
    expect(GMAIL_TOOLS.map((tool) => tool.name)).toEqual(["gmail_search", "gmail_read_message", "gmail_list_labels"]);
    expect(DRIVE_TOOLS.map((tool) => tool.name)).toEqual(["drive_list_files", "drive_read_file"]);
    expect(CALENDAR_TOOLS.map((tool) => tool.name)).toEqual(["calendar_list_events", "calendar_search_events", "calendar_read_event"]);
    for (const tool of [...GMAIL_TOOLS, ...DRIVE_TOOLS, ...CALENDAR_TOOLS]) expect(tool.readOnlyHint).toBe(true);
    expect(googleToolsFor("gmail")).toBe(GMAIL_TOOLS);
    expect(googleToolsFor("gdrive")).toBe(DRIVE_TOOLS);
    expect(googleToolsFor("gcal")).toBe(CALENDAR_TOOLS);
    expect(isGoogleServerId("gmail")).toBe(true);
    expect(isGoogleServerId("gdrive")).toBe(true);
    expect(isGoogleServerId("gcal")).toBe(true);
    expect(isGoogleServerId("slack")).toBe(false);
    expect(isGoogleTool("gmail_search")).toBe(true);
    expect(isGoogleTool("drive_read_file")).toBe(true);
    expect(isGoogleTool("calendar_list_events")).toBe(true);
    expect(isGoogleTool("gmail_send")).toBe(false);
  });

  it("has no write tool in the catalog", () => {
    const names = [...GMAIL_TOOLS, ...DRIVE_TOOLS, ...CALENDAR_TOOLS].map((tool) => tool.name).join(" ");
    expect(names).not.toMatch(/send|delete|modify|share|upload|create|trash/);
  });
});

describe("gmailBodyText", () => {
  it("prefers text/plain over html, and strips html as a fallback", () => {
    const multipart = {
      parts: [
        { mimeType: "text/plain", body: { data: b64("Hello plain") } },
        { mimeType: "text/html", body: { data: b64("<p>Hello <b>html</b></p>") } },
      ],
    };
    expect(gmailBodyText(multipart)).toBe("Hello plain");
    const htmlOnly = { parts: [{ mimeType: "text/html", body: { data: b64("<p>Hello &amp; <b>world</b></p>") } }] };
    expect(gmailBodyText(htmlOnly)).toBe("Hello & world");
    const single = { body: { data: b64("Single part") } };
    expect(gmailBodyText(single)).toBe("Single part");
    expect(gmailBodyText({})).toBe("");
  });
});

describe("gmail tools", () => {
  it("searches and returns subject/from/date per hit", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      const href = String(url);
      seen.push(href);
      if (href.includes("/messages?q=")) return jsonResponse({ messages: [{ id: "abc" }, { id: "def" }] });
      if (href.includes("/messages/abc")) {
        return jsonResponse({
          id: "abc",
          threadId: "t1",
          snippet: "snip",
          payload: { headers: [
            { name: "Subject", value: "Invoice" },
            { name: "From", value: "boss@example.com" },
            { name: "Date", value: "Mon, 7 Dec 2026" },
          ] },
        });
      }
      if (href.includes("/messages/def")) {
        return jsonResponse({
          id: "def",
          threadId: "t2",
          snippet: "",
          payload: { headers: [{ name: "Subject", value: "Hello" }, { name: "From", value: "a@b.c" }] },
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("gmail_search", { query: "invoice" }, TOKEN, fetchImpl)) as {
      messages: Array<{ id: string; subject: string; from: string }>;
    };
    expect(out.messages).toHaveLength(2);
    expect(out.messages[0]).toMatchObject({ id: "abc", subject: "Invoice", from: "boss@example.com" });
    expect(seen[0]).toContain("q=invoice");
    expect(seen[0]).toContain("maxResults=10");
  });

  it("caps maxResults at 25 and rejects an empty or huge query", async () => {
    const fetchImpl = (async (url: string | URL) => {
      expect(String(url)).toContain("maxResults=25");
      return jsonResponse({ messages: [] });
    }) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("gmail_search", { query: "x", maxResults: 99 }, TOKEN, fetchImpl)) as { messages: unknown[] };
    expect(out.messages).toEqual([]);
    expect(await executeGoogleTool("gmail_search", { query: "  " }, TOKEN, fetchImpl)).toMatch(/Give gmail_search a query/);
    expect(await executeGoogleTool("gmail_search", { query: "x".repeat(501) }, TOKEN, fetchImpl)).toMatch(/too long/);
  });

  it("reads a message body", async () => {
    const fetchImpl = (async () => jsonResponse({
      id: "abc",
      payload: {
        headers: [{ name: "Subject", value: "Hi" }, { name: "From", value: "a@b.c" }],
        parts: [{ mimeType: "text/plain", body: { data: b64("Body text here") } }],
      },
    })) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("gmail_read_message", { messageId: "abc" }, TOKEN, fetchImpl)) as { body: string; subject: string };
    expect(out.body).toBe("Body text here");
    expect(out.subject).toBe("Hi");
    expect(await executeGoogleTool("gmail_read_message", { messageId: "" }, TOKEN, fetchImpl)).toMatch(/messageId/);
  });

  it("lists labels", async () => {
    const fetchImpl = (async () => jsonResponse({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }] })) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("gmail_list_labels", {}, TOKEN, fetchImpl)) as { labels: Array<{ name: string }> };
    expect(out.labels).toEqual([{ id: "INBOX", name: "INBOX", type: "system" }]);
  });

  it("turns a 401 into a sign-in-again message, not a crash", async () => {
    const fetchImpl = (async () => jsonResponse({ error: { message: "Invalid Credentials" } }, 401)) as typeof fetch;
    expect(await executeGoogleTool("gmail_search", { query: "x" }, TOKEN, fetchImpl)).toMatch(/Sign in again/);
    expect(await executeGoogleTool("gmail_search", { query: "x" }, "", fetchImpl)).toMatch(/Sign in to Google first/);
  });
});

describe("drive tools", () => {
  it("lists files newest first, with and without a query", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return jsonResponse({ files: [{ id: "f1", name: "Budget", mimeType: "text/plain", size: "12", modifiedTime: "2026-12-07T00:00:00Z" }] });
    }) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("drive_list_files", {}, TOKEN, fetchImpl)) as {
      files: Array<{ id: string; name: string; size: number }>;
    };
    expect(out.files).toEqual([{ id: "f1", name: "Budget", mimeType: "text/plain", size: 12, modifiedTime: "2026-12-07T00:00:00Z" }]);
    expect(seen[0]).toContain("orderBy=modifiedTime+desc");
    expect(seen[0]).not.toContain("q=");
    await executeGoogleTool("drive_list_files", { query: "name contains 'budget'", pageSize: 99 }, TOKEN, fetchImpl);
    expect(seen[1]).toContain("pageSize=50");
    expect(seen[1]).toContain("q=name+contains");
  });

  it("reads a text file's content", async () => {
    const fetchImpl = (async (url: string | URL) => {
      const href = String(url);
      if (href.includes("alt=media")) return textResponse("file contents here");
      return jsonResponse({ id: "f1", name: "notes.txt", mimeType: "text/plain", size: "18" });
    }) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("drive_read_file", { fileId: "f1" }, TOKEN, fetchImpl)) as { content: string; name: string };
    expect(out.content).toBe("file contents here");
    expect(out.name).toBe("notes.txt");
    expect(await executeGoogleTool("drive_read_file", { fileId: "" }, TOKEN, fetchImpl)).toMatch(/fileId/);
  });

  it("exports a Google Doc as text", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      if (String(url).includes("/export")) return textResponse("doc text");
      return jsonResponse({ id: "d1", name: "Doc", mimeType: "application/vnd.google-apps.document" });
    }) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("drive_read_file", { fileId: "d1" }, TOKEN, fetchImpl)) as { content: string };
    expect(out.content).toBe("doc text");
    expect(seen[1]).toContain("/export?mimeType=text%2Fplain");
  });

  it("returns metadata only for binary and oversized files", async () => {
    const fetchImpl = (async () => jsonResponse({ id: "b1", name: "photo.png", mimeType: "image/png", size: "4000" })) as typeof fetch;
    const binary = JSON.parse(await executeGoogleTool("drive_read_file", { fileId: "b1" }, TOKEN, fetchImpl)) as { content: unknown; note: string };
    expect(binary.content).toBeNull();
    expect(binary.note).toMatch(/only its details are shown/);
    const big = (async () => jsonResponse({ id: "t1", name: "big.txt", mimeType: "text/plain", size: "500000" })) as typeof fetch;
    const oversized = JSON.parse(await executeGoogleTool("drive_read_file", { fileId: "t1" }, TOKEN, big)) as { content: unknown; note: string };
    expect(oversized.content).toBeNull();
    expect(oversized.note).toMatch(/over the .* read limit/);
  });
});

describe("calendar tools", () => {
  const event = {
    id: "e1",
    summary: "Dentist",
    description: "Checkup",
    location: "Main St",
    htmlLink: "https://calendar.google.com/event?eid=e1",
    start: { dateTime: "2026-12-08T10:00:00-08:00" },
    end: { dateTime: "2026-12-08T11:00:00-08:00" },
    attendees: [{ email: "a@b.c", displayName: "Ann", responseStatus: "accepted" }],
  };

  it("lists upcoming events from now, soonest first", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return jsonResponse({ items: [event] });
    }) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("calendar_list_events", {}, TOKEN, fetchImpl)) as {
      events: Array<{ id: string; title: string; start: string }>;
    };
    expect(out.events).toEqual([
      {
        id: "e1",
        title: "Dentist",
        start: "2026-12-08T10:00:00-08:00",
        end: "2026-12-08T11:00:00-08:00",
        location: "Main St",
        description: "Checkup",
        htmlLink: "https://calendar.google.com/event?eid=e1",
      },
    ]);
    expect(seen[0]).toContain("/calendars/primary/events?");
    expect(seen[0]).toContain("singleEvents=true");
    expect(seen[0]).toContain("orderBy=startTime");
    expect(seen[0]).toContain("timeMin=");
  });

  it("searches by text and reads one event in full", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      if (String(url).includes("/events/e1")) return jsonResponse(event);
      return jsonResponse({ items: [event] });
    }) as typeof fetch;
    const found = JSON.parse(await executeGoogleTool("calendar_search_events", { query: "dentist" }, TOKEN, fetchImpl)) as {
      events: Array<{ id: string }>;
    };
    expect(found.events).toHaveLength(1);
    expect(seen[0]).toContain("q=dentist");
    expect(await executeGoogleTool("calendar_search_events", { query: "  " }, TOKEN, fetchImpl)).toMatch(/Give calendar_search_events a query/);
    const read = JSON.parse(await executeGoogleTool("calendar_read_event", { eventId: "e1" }, TOKEN, fetchImpl)) as {
      title: string;
      attendees: Array<{ email: string }>;
    };
    expect(read.title).toBe("Dentist");
    expect(read.attendees).toEqual([{ email: "a@b.c", name: "Ann", status: "accepted" }]);
    expect(await executeGoogleTool("calendar_read_event", { eventId: "" }, TOKEN, fetchImpl)).toMatch(/eventId/);
  });

  it("says so plainly when there are no events", async () => {
    const fetchImpl = (async () => jsonResponse({ items: [] })) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("calendar_list_events", {}, TOKEN, fetchImpl)) as { events: unknown[]; note: string };
    expect(out.events).toEqual([]);
    expect(out.note).toMatch(/No upcoming events/);
  });
});

describe("google error text", () => {
  it("explains 401/403/404 plainly", () => {
    expect(googleErrorText(401, "bad", "https://gmail.googleapis.com/x")).toMatch(/Sign in again/);
    expect(googleErrorText(403, "denied", "https://www.googleapis.com/drive/v3/files")).toMatch(/403/);
    expect(googleErrorText(404, undefined, "https://gmail.googleapis.com/x")).toMatch(/not found/);
    expect(googleErrorText(401, "bad", "https://www.googleapis.com/calendar/v3/calendars/primary/events")).toMatch(/Calendar.*Sign in again/);
  });

  it("rejects unknown tools without throwing", async () => {
    const fetchImpl = (async () => jsonResponse({})) as typeof fetch;
    expect(await executeGoogleTool("gmail_send", {}, TOKEN, fetchImpl)).toMatch(/Unknown Google tool/);
  });
});
