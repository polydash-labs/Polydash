import { describe, expect, it } from "vitest";
import {
  LINEAR_TOOLS,
  executeLinearTool,
  isLinearServerId,
  isLinearTool,
  linearErrorText,
} from "./linear";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const TOKEN = "lin_api_test-token";

const ISSUE = {
  id: "uuid-1",
  identifier: "ENG-123",
  title: "Login crash",
  state: { name: "Todo" },
  assignee: { name: "Ann" },
  team: { key: "ENG", name: "Engineering" },
  updatedAt: "2026-12-07T10:00:00Z",
};

describe("linear tool catalog", () => {
  it("offers four read-only tools", () => {
    expect(LINEAR_TOOLS.map((tool) => tool.name)).toEqual([
      "linear_list_issues",
      "linear_search_issues",
      "linear_read_issue",
      "linear_list_projects",
    ]);
    for (const tool of LINEAR_TOOLS) expect(tool.readOnlyHint).toBe(true);
    expect(isLinearServerId("linear")).toBe(true);
    expect(isLinearServerId("spotify")).toBe(false);
    expect(isLinearTool("linear_read_issue")).toBe(true);
    expect(isLinearTool("linear_create_issue")).toBe(false);
  });

  it("has no write tool in the catalog", () => {
    const names = LINEAR_TOOLS.map((tool) => tool.name).join(" ");
    expect(names).not.toMatch(/create|update|delete|archive/);
  });
});

describe("linear tools", () => {
  it("lists issues, newest first, as GraphQL", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return jsonResponse({ data: { issues: { nodes: [ISSUE] } } });
    }) as typeof fetch;
    const out = JSON.parse(await executeLinearTool("linear_list_issues", {}, TOKEN, fetchImpl)) as {
      issues: Array<{ identifier: string; title: string }>;
    };
    expect(out.issues).toEqual([
      { id: "uuid-1", identifier: "ENG-123", title: "Login crash", state: "Todo", assignee: "Ann", team: "ENG", updatedAt: "2026-12-07T10:00:00Z" },
    ]);
    expect(seen[0].url).toBe("https://api.linear.app/graphql");
    expect(String(seen[0].body.query)).toContain("issues(first:");
    expect(String(seen[0].body.query)).toContain("orderBy: updatedAt");
  });

  it("filters by team key and searches by term", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      const query = String(seen[seen.length - 1].query);
      if (query.includes("searchIssues")) return jsonResponse({ data: { searchIssues: { nodes: [ISSUE] } } });
      return jsonResponse({ data: { issues: { nodes: [] } } });
    }) as typeof fetch;
    const empty = JSON.parse(await executeLinearTool("linear_list_issues", { teamKey: "ENG" }, TOKEN, fetchImpl)) as {
      issues: unknown[];
      note: string;
    };
    expect(empty.issues).toEqual([]);
    expect(empty.note).toMatch(/No issues found/);
    expect(String(seen[0].query)).toContain('team: { key: { eq: "ENG" } }');
    const found = JSON.parse(await executeLinearTool("linear_search_issues", { query: "login crash" }, TOKEN, fetchImpl)) as {
      issues: Array<{ identifier: string }>;
    };
    expect(found.issues).toHaveLength(1);
    expect(found.issues[0].identifier).toBe("ENG-123");
    expect(seen[1].variables).toEqual({ term: "login crash", first: 20 });
    expect(await executeLinearTool("linear_search_issues", { query: "  " }, TOKEN, fetchImpl)).toMatch(/Give linear_search_issues a query/);
  });

  it("reads one issue in full by identifier", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        data: {
          issue: {
            ...ISSUE,
            description: "Crashes on sign-in.",
            priority: 2,
            url: "https://linear.app/eng/issue/ENG-123",
            createdAt: "2026-12-06T10:00:00Z",
          },
        },
      })) as typeof fetch;
    const out = JSON.parse(await executeLinearTool("linear_read_issue", { issueId: "ENG-123" }, TOKEN, fetchImpl)) as {
      identifier: string;
      description: string;
      priority: number;
      url: string;
    };
    expect(out).toMatchObject({ identifier: "ENG-123", description: "Crashes on sign-in.", priority: 2, url: "https://linear.app/eng/issue/ENG-123" });
    expect(await executeLinearTool("linear_read_issue", { issueId: "" }, TOKEN, fetchImpl)).toMatch(/identifier/);
  });

  it("lists projects", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ data: { projects: { nodes: [{ id: "p1", name: "Launch", state: "started", startDate: "2026-12-01", targetDate: "2027-01-15" }] } } })) as typeof fetch;
    const out = JSON.parse(await executeLinearTool("linear_list_projects", {}, TOKEN, fetchImpl)) as {
      projects: Array<{ name: string; state: string }>;
    };
    expect(out.projects).toEqual([{ id: "p1", name: "Launch", state: "started", startDate: "2026-12-01", targetDate: "2027-01-15" }]);
  });

  it("turns GraphQL errors and a 401 into plain messages", async () => {
    const gqlError = (async () => jsonResponse({ errors: [{ message: "Cannot query field" }] })) as typeof fetch;
    expect(await executeLinearTool("linear_list_issues", {}, TOKEN, gqlError)).toMatch(/Linear said: Cannot query field/);
    const denied = (async () => jsonResponse({ message: "Unauthorized" }, 401)) as typeof fetch;
    expect(await executeLinearTool("linear_list_issues", {}, TOKEN, denied)).toMatch(/Sign in again/);
    expect(await executeLinearTool("linear_list_issues", {}, "", denied)).toMatch(/Sign in to Linear first/);
    expect(await executeLinearTool("linear_nope", {}, TOKEN, denied)).toMatch(/Unknown Linear tool/);
    expect(linearErrorText(404, undefined)).toMatch(/not found/);
    expect(linearErrorText(429, undefined)).toMatch(/rate-limiting/);
  });
});
