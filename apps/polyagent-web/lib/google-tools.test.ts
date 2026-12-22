import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GOOGLE_HOSTED_QUICK_ACTIONS,
  GOOGLE_HOSTED_TOOL_DEFS,
  GOOGLE_TOOLS,
  executeGoogleTool,
  gmailBodyText,
  googleErrorText,
  googleHostedPrompt,
  handleGoogleTool,
  hostedGoogleEnabled,
  isGoogleAuthExpiredText,
  isGoogleTool,
} from "./google-tools.ts";

const ENABLED = { POLYAGENT_HOSTED_GOOGLE_ENABLED: "1" };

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
  it("lists only read-only tools, and no write tool exists", () => {
    assert.deepEqual(
      GOOGLE_TOOLS.map((tool) => tool.name),
      ["gmail_search", "gmail_read_message", "gmail_list_labels", "drive_list_files", "drive_read_file", "calendar_list_events", "calendar_search_events", "calendar_read_event"],
    );
    for (const tool of GOOGLE_TOOLS) assert.equal(tool.readOnlyHint, true);
    const names = GOOGLE_TOOLS.map((tool) => tool.name).join(" ");
    assert.doesNotMatch(names, /send|delete|modify|share|upload|create|trash/);
    assert.equal(isGoogleTool("gmail_search"), true);
    assert.equal(isGoogleTool("calendar_list_events"), true);
    assert.equal(isGoogleTool("gmail_send"), false);
  });
});

describe("hosted google flag", () => {
  it("is on only when the flag is exactly 1", () => {
    assert.equal(hostedGoogleEnabled({ POLYAGENT_HOSTED_GOOGLE_ENABLED: "1" }), true);
    assert.equal(hostedGoogleEnabled({}), false);
    assert.equal(hostedGoogleEnabled({ POLYAGENT_HOSTED_GOOGLE_ENABLED: "0" }), false);
    assert.equal(hostedGoogleEnabled({ POLYAGENT_HOSTED_GOOGLE_ENABLED: "on" }), false);
    assert.equal(hostedGoogleEnabled({ POLYAGENT_HOSTED_GOOGLE_ENABLED: "true" }), false);
  });

  it("refuses with 503 when the flag is off and runs nothing", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      return jsonResponse({ items: [] });
    }) as typeof fetch;
    const off = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tool: "calendar_list_events", arguments: {} }),
      }),
      fetchImpl,
      {},
    );
    assert.equal(off.status, 503);
    const offText = await off.text();
    assert.match(offText, /not turned on yet/i);
    assert.doesNotMatch(offText, /POLYAGENT_HOSTED_GOOGLE_ENABLED/);
    assert.equal(calls.length, 0);
    const on = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tool: "calendar_list_events", arguments: {} }),
      }),
      fetchImpl,
      ENABLED,
    );
    assert.equal(on.status, 200);
    assert.equal(calls.length, 1);
  });

  it("marks a 401 tool result as authExpired so the page can refresh once", async () => {
    const expired = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tool: "gmail_search", arguments: { query: "x" } }),
      }),
      (async () => jsonResponse({ error: { message: "Invalid Credentials" } }, 401)) as typeof fetch,
      ENABLED,
    );
    assert.equal(expired.status, 200);
    const expiredBody = (await expired.json()) as { authExpired?: boolean; result: string };
    assert.equal(expiredBody.authExpired, true);
    assert.match(expiredBody.result, /Sign in again/);
    assert.equal(isGoogleAuthExpiredText(expiredBody.result), true);
    assert.equal(isGoogleAuthExpiredText("No messages matched."), false);

    const good = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tool: "gmail_list_labels", arguments: {} }),
      }),
      (async () => jsonResponse({ labels: [] })) as typeof fetch,
      ENABLED,
    );
    const goodBody = (await good.json()) as { authExpired?: boolean };
    assert.equal(goodBody.authExpired, undefined);
  });
});

describe("hosted chat defs", () => {
  it("offers the same eight read-only tools in the stream function shape", () => {
    assert.deepEqual(
      GOOGLE_HOSTED_TOOL_DEFS.map((tool) => tool.name),
      GOOGLE_TOOLS.map((tool) => tool.name),
    );
    for (const def of GOOGLE_HOSTED_TOOL_DEFS) {
      assert.equal(typeof def.description, "string");
      assert.ok(def.description.length > 0);
      assert.equal(typeof def.input_schema, "object");
    }
    assert.doesNotMatch(GOOGLE_HOSTED_TOOL_DEFS.map((tool) => tool.name).join(" "), /send|delete|modify|share|upload|create|trash/);
  });

  it("prompts read-only and quick actions cover email, calendar, and Drive", () => {
    const prompt = googleHostedPrompt();
    assert.match(prompt, /read-only/i);
    assert.match(prompt, /cannot send, delete, share, upload, create, or change/);
    assert.match(prompt, /gmail_search/);
    assert.match(prompt, /drive_list_files/);
    assert.match(prompt, /calendar_list_events/);
    assert.match(prompt, /sign-in expired/);
    assert.deepEqual(
      GOOGLE_HOSTED_QUICK_ACTIONS.map((action) => action.label),
      ["Check my email", "What's on my calendar?", "Find a file in Drive"],
    );
    for (const action of GOOGLE_HOSTED_QUICK_ACTIONS) assert.ok(action.example.length > 0);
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
    assert.equal(gmailBodyText(multipart), "Hello plain");
    const htmlOnly = { parts: [{ mimeType: "text/html", body: { data: b64("<p>Hello &amp; <b>world</b></p>") } }] };
    assert.equal(gmailBodyText(htmlOnly), "Hello & world");
    assert.equal(gmailBodyText({ body: { data: b64("Single part") } }), "Single part");
    assert.equal(gmailBodyText({}), "");
  });
});

describe("gmail tools", () => {
  it("searches and returns subject/from/date per hit", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      const href = String(url);
      seen.push(href);
      if (href.includes("/messages?q=")) return jsonResponse({ messages: [{ id: "abc" }] });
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
    }) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("gmail_search", { query: "invoice" }, TOKEN, fetchImpl)) as {
      messages: Array<{ id: string; subject: string; from: string }>;
    };
    assert.equal(out.messages.length, 1);
    assert.deepEqual(out.messages[0], {
      id: "abc",
      threadId: "t1",
      subject: "Invoice",
      from: "boss@example.com",
      to: "",
      date: "Mon, 7 Dec 2026",
      snippet: "snip",
    });
    assert.match(seen[0], /q=invoice/);
    assert.match(seen[0], /maxResults=10/);
  });

  it("reads a message body and rejects a missing id", async () => {
    const fetchImpl = (async () => jsonResponse({
      id: "abc",
      payload: {
        headers: [{ name: "Subject", value: "Hi" }],
        parts: [{ mimeType: "text/plain", body: { data: b64("Body text here") } }],
      },
    })) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("gmail_read_message", { messageId: "abc" }, TOKEN, fetchImpl)) as { body: string };
    assert.equal(out.body, "Body text here");
    assert.match(await executeGoogleTool("gmail_read_message", { messageId: "" }, TOKEN, fetchImpl), /messageId/);
  });

  it("turns a 401 into a sign-in-again message, not a throw", async () => {
    const fetchImpl = (async () => jsonResponse({ error: { message: "Invalid Credentials" } }, 401)) as typeof fetch;
    assert.match(await executeGoogleTool("gmail_search", { query: "x" }, TOKEN, fetchImpl), /Sign in again/);
    assert.match(await executeGoogleTool("gmail_search", { query: "x" }, "", fetchImpl), /No Google token/);
  });
});

describe("drive tools", () => {
  it("lists files newest first and caps pageSize at 50", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return jsonResponse({ files: [{ id: "f1", name: "Budget", mimeType: "text/plain", size: "12", modifiedTime: "2026-12-07T00:00:00Z" }] });
    }) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("drive_list_files", { pageSize: 99 }, TOKEN, fetchImpl)) as {
      files: Array<{ size: number }>;
    };
    assert.deepEqual(out.files, [{ id: "f1", name: "Budget", mimeType: "text/plain", size: 12, modifiedTime: "2026-12-07T00:00:00Z" }]);
    assert.match(seen[0], /pageSize=50/);
    assert.match(seen[0], /orderBy=modifiedTime\+desc/);
  });

  it("reads a text file and exports a Google Doc", async () => {
    const fetchImpl = (async (url: string | URL) => {
      const href = String(url);
      if (href.includes("alt=media")) return textResponse("file contents here");
      if (href.includes("/export")) return textResponse("doc text");
      if (href.includes("/files/d1")) return jsonResponse({ id: "d1", name: "Doc", mimeType: "application/vnd.google-apps.document" });
      return jsonResponse({ id: "f1", name: "notes.txt", mimeType: "text/plain", size: "18" });
    }) as typeof fetch;
    const text = JSON.parse(await executeGoogleTool("drive_read_file", { fileId: "f1" }, TOKEN, fetchImpl)) as { content: string };
    assert.equal(text.content, "file contents here");
    const doc = JSON.parse(await executeGoogleTool("drive_read_file", { fileId: "d1" }, TOKEN, fetchImpl)) as { content: string };
    assert.equal(doc.content, "doc text");
  });

  it("returns metadata only for binary files", async () => {
    const fetchImpl = (async () => jsonResponse({ id: "b1", name: "photo.png", mimeType: "image/png", size: "4000" })) as typeof fetch;
    const out = JSON.parse(await executeGoogleTool("drive_read_file", { fileId: "b1" }, TOKEN, fetchImpl)) as { content: unknown; note: string };
    assert.equal(out.content, null);
    assert.match(out.note, /only its details are shown/);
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
    assert.equal(out.events.length, 1);
    assert.equal(out.events[0].title, "Dentist");
    assert.match(seen[0], /\/calendars\/primary\/events\?/);
    assert.match(seen[0], /singleEvents=true/);
    assert.match(seen[0], /orderBy=startTime/);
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
    assert.equal(found.events.length, 1);
    assert.match(seen[0], /q=dentist/);
    assert.match(await executeGoogleTool("calendar_search_events", { query: "  " }, TOKEN, fetchImpl), /Give calendar_search_events a query/);
    const read = JSON.parse(await executeGoogleTool("calendar_read_event", { eventId: "e1" }, TOKEN, fetchImpl)) as {
      title: string;
      attendees: Array<{ email: string }>;
    };
    assert.equal(read.title, "Dentist");
    assert.deepEqual(read.attendees, [{ email: "a@b.c", name: "Ann", status: "accepted" }]);
  });

  it("runs through the route with the caller's token", async () => {
    const fetchImpl = (async () => jsonResponse({ items: [event] })) as typeof fetch;
    const response = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tool: "calendar_list_events", arguments: {} }),
      }),
      fetchImpl,
      ENABLED,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; tool: string; result: { events: Array<{ title: string }> } };
    assert.equal(body.tool, "calendar_list_events");
    assert.equal(body.result.events[0].title, "Dentist");
  });
});

describe("googleErrorText", () => {
  it("explains 401/403/404 plainly", () => {
    assert.match(googleErrorText(401, "bad", "https://gmail.googleapis.com/x"), /Sign in again/);
    assert.match(googleErrorText(403, "denied", "https://www.googleapis.com/drive/v3/files"), /403/);
    assert.match(googleErrorText(404, undefined, "https://gmail.googleapis.com/x"), /not found/);
    assert.match(googleErrorText(401, "bad", "https://www.googleapis.com/calendar/v3/calendars/primary/events"), /Calendar.*Sign in again/);
  });
});

describe("handleGoogleTool", () => {
  it("requires a Bearer token and a known read-only tool", async () => {
    const noToken = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool: "gmail_list_labels", arguments: {} }),
      }),
      fetch,
      ENABLED,
    );
    assert.equal(noToken.status, 401);
    const badTool = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tool: "gmail_send", arguments: {} }),
      }),
      fetch,
      ENABLED,
    );
    assert.equal(badTool.status, 400);
    assert.match(await badTool.text(), /Read-only tools/);
  });

  it("runs a tool and returns its result as JSON", async () => {
    const fetchImpl = (async () => jsonResponse({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }] })) as typeof fetch;
    const response = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tool: "gmail_list_labels", arguments: {} }),
      }),
      fetchImpl,
      ENABLED,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; tool: string; result: { labels: Array<{ name: string }> } };
    assert.equal(body.ok, true);
    assert.equal(body.tool, "gmail_list_labels");
    assert.deepEqual(body.result.labels, [{ id: "INBOX", name: "INBOX", type: "system" }]);
  });

  it("passes a plain-text tool failure through without crashing", async () => {
    const fetchImpl = (async () => jsonResponse({ error: { message: "Invalid Credentials" } }, 401)) as typeof fetch;
    const response = await handleGoogleTool(
      new Request("https://polyagent.cloud/api/google/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tool: "gmail_search", arguments: { query: "x" } }),
      }),
      fetchImpl,
      ENABLED,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { result: string };
    assert.match(body.result, /Sign in again/);
  });
});
