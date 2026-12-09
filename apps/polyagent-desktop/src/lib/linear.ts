/**
 * Linear read-only tools.
 *
 * Linear has no REST API, so these tools call its GraphQL endpoint with
 * the broker access token the desktop already stores in the OS keychain
 * (connector:linear, scope `read`). Read-only scope only: nothing here
 * creates, updates, or deletes anything.
 *
 * The token is passed in by the caller and never logged or stored here.
 * All network I/O goes through an injectable fetch so tests can mock it.
 */
import type { McpTool } from "./mcp";

export const LINEAR_API = "https://api.linear.app/graphql";
export const LINEAR_SERVER_ID = "linear";

export function isLinearServerId(id: string): boolean {
  return id === LINEAR_SERVER_ID;
}

const READ_ONLY: Pick<McpTool, "readOnlyHint"> = { readOnlyHint: true };

export const LINEAR_TOOLS: McpTool[] = [
  {
    name: "linear_list_issues",
    description: "List recently updated Linear issues (read-only). Returns id, identifier (e.g. ENG-123), title, state, assignee, and team, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        maxResults: { type: "number", description: "How many issues to return (1-50, default 20)." },
        teamKey: { type: "string", description: "Optional team key (e.g. ENG) to list only that team's issues." },
      },
    },
    ...READ_ONLY,
  },
  {
    name: "linear_search_issues",
    description: "Search Linear issues by text (read-only). Searches titles and descriptions. Returns id, identifier, title, state, and assignee.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to search for, e.g. 'login crash'." },
        maxResults: { type: "number", description: "How many issues to return (1-50, default 20)." },
      },
      required: ["query"],
    },
    ...READ_ONLY,
  },
  {
    name: "linear_read_issue",
    description: "Read one Linear issue in full (read-only). Returns identifier, title, description, state, priority, assignee, team, and link. Give the identifier (e.g. ENG-123) or the issue id.",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "string", description: "The issue identifier (e.g. ENG-123) or id." },
      },
      required: ["issueId"],
    },
    ...READ_ONLY,
  },
  {
    name: "linear_list_projects",
    description: "List Linear projects (read-only). Returns id, name, state, start date, and target date.",
    inputSchema: {
      type: "object",
      properties: {
        maxResults: { type: "number", description: "How many projects to return (1-50, default 20)." },
      },
    },
    ...READ_ONLY,
  },
];

export function isLinearTool(name: string): boolean {
  return LINEAR_TOOLS.some((tool) => tool.name === name);
}

export class LinearApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LinearApiError";
  }
}

type FetchImpl = typeof fetch;

function argString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function argCount(args: Record<string, unknown>, key: string, fallback: number, max: number): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(1, Math.floor(value)), max);
}

/** Plain-language failure for a Linear call. A 401 means the token is dead: sign in again. */
export function linearErrorText(status: number, detail: string | undefined): string {
  if (status === 401) return "Linear rejected the sign-in (401). Sign in again in Connectors.";
  if (status === 403) return `Linear refused this request (403): ${detail ?? "the account may not have access."}`;
  if (status === 404) return "That Linear issue or project was not found (404).";
  if (status === 429) return "Linear is rate-limiting requests (429). Try again shortly.";
  return `Linear returned ${status}${detail ? `: ${detail}` : "."}`;
}

interface LinearIssueNode {
  id?: string;
  identifier?: string;
  title?: string;
  description?: string;
  priority?: number;
  url?: string;
  createdAt?: string;
  updatedAt?: string;
  state?: { name?: string };
  assignee?: { name?: string };
  team?: { key?: string; name?: string };
}

const ISSUE_FIELDS = "id identifier title state { name } assignee { name } team { key name } updatedAt";

function issueSummary(issue: LinearIssueNode): Record<string, unknown> {
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    state: issue.state?.name,
    assignee: issue.assignee?.name,
    team: issue.team?.key,
    updatedAt: issue.updatedAt,
  };
}

async function graphql(accessToken: string, query: string, variables: Record<string, unknown>, fetchImpl: FetchImpl): Promise<Record<string, unknown>> {
  const response = await fetchImpl(LINEAR_API, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    throw new LinearApiError(response.status, linearErrorText(response.status, undefined));
  }
  const errors = payload.errors as Array<{ message?: string }> | undefined;
  if (errors?.length) {
    throw new LinearApiError(response.status, `Linear said: ${errors.map((error) => error.message ?? "unknown error").join("; ")}`.slice(0, 300));
  }
  const data = payload.data as Record<string, unknown> | undefined;
  if (!data) throw new LinearApiError(response.status, "Linear returned no data.");
  return data;
}

async function linearListIssues(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const maxResults = argCount(args, "maxResults", 20, 50);
  const teamKey = argString(args, "teamKey");
  const filter = teamKey ? `, filter: { team: { key: { eq: ${JSON.stringify(teamKey)} } } }` : "";
  const data = await graphql(
    accessToken,
    `query ListIssues($first: Int!) { issues(first: $first, orderBy: updatedAt${filter}) { nodes { ${ISSUE_FIELDS} } } }`,
    { first: maxResults },
    fetchImpl,
  );
  const nodes = ((data.issues as { nodes?: LinearIssueNode[] } | undefined)?.nodes ?? []).map(issueSummary);
  if (nodes.length === 0) return JSON.stringify({ issues: [], note: "No issues found." });
  return JSON.stringify({ issues: nodes }, null, 2);
}

async function linearSearchIssues(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const query = argString(args, "query");
  if (!query) return "Give linear_search_issues a query, e.g. 'login crash'.";
  if (query.length > 500) return "That Linear query is too long (500 characters max).";
  const maxResults = argCount(args, "maxResults", 20, 50);
  const data = await graphql(
    accessToken,
    `query SearchIssues($term: String!, $first: Int!) { searchIssues(term: $term, first: $first) { nodes { ${ISSUE_FIELDS} } } }`,
    { term: query, first: maxResults },
    fetchImpl,
  );
  const nodes = ((data.searchIssues as { nodes?: LinearIssueNode[] } | undefined)?.nodes ?? []).map(issueSummary);
  if (nodes.length === 0) return JSON.stringify({ query, issues: [], note: "No issues matched." });
  return JSON.stringify({ query, issues: nodes }, null, 2);
}

async function linearReadIssue(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const issueId = argString(args, "issueId");
  if (!issueId) return "Give linear_read_issue an issue identifier, e.g. ENG-123.";
  const data = await graphql(
    accessToken,
    `query ReadIssue($id: String!) { issue(id: $id) { id identifier title description priority url createdAt updatedAt state { name } assignee { name } team { key name } } }`,
    { id: issueId },
    fetchImpl,
  );
  const issue = data.issue as LinearIssueNode | null | undefined;
  if (!issue) return "That Linear issue was not found.";
  return JSON.stringify(
    {
      ...issueSummary(issue),
      description: issue.description,
      priority: issue.priority,
      url: issue.url,
      createdAt: issue.createdAt,
      teamName: issue.team?.name,
    },
    null,
    2,
  );
}

async function linearListProjects(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const maxResults = argCount(args, "maxResults", 20, 50);
  const data = await graphql(
    accessToken,
    `query ListProjects($first: Int!) { projects(first: $first) { nodes { id name state startDate targetDate } } }`,
    { first: maxResults },
    fetchImpl,
  );
  const projects = ((data.projects as { nodes?: Array<{ id?: string; name?: string; state?: string; startDate?: string; targetDate?: string }> } | undefined)?.nodes ?? []).map(
    (project) => ({ id: project.id, name: project.name, state: project.state, startDate: project.startDate, targetDate: project.targetDate }),
  );
  if (projects.length === 0) return JSON.stringify({ projects: [], note: "No projects found." });
  return JSON.stringify({ projects }, null, 2);
}

/**
 * Run one Linear tool and return its result as a string for the chat.
 * Unknown tools and Linear failures come back as plain text, never
 * thrown, so a failed tool call reads as an honest failure in the turn.
 */
export async function executeLinearTool(
  name: string,
  args: Record<string, unknown>,
  accessToken: string,
  fetchImpl: FetchImpl = fetch,
): Promise<string> {
  if (!accessToken) return "Sign in to Linear first — there is no token for this connector.";
  try {
    switch (name) {
      case "linear_list_issues":
        return await linearListIssues(accessToken, args, fetchImpl);
      case "linear_search_issues":
        return await linearSearchIssues(accessToken, args, fetchImpl);
      case "linear_read_issue":
        return await linearReadIssue(accessToken, args, fetchImpl);
      case "linear_list_projects":
        return await linearListProjects(accessToken, args, fetchImpl);
      default:
        return `Unknown Linear tool ${name}.`;
    }
  } catch (error) {
    if (error instanceof LinearApiError) return error.message;
    return error instanceof Error ? error.message : "The Linear request failed.";
  }
}
