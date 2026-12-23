import { executeConnectorTool } from "@/lib/connector-tools";
export const runtime = "nodejs";
export async function POST(request: Request) {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return Response.json({ error: "Not connected." }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const provider = typeof body.provider === "string" ? body.provider : "";
  const tool = typeof body.tool === "string" ? body.tool : "";
  const args = body.args && typeof body.args === "object" ? (body.args as Record<string, unknown>) : {};
  try {
    const output = await executeConnectorTool(provider, tool, args, token);
    return Response.json({ output });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message.slice(0, 180) : "Tool failed." }, { status: 400 });
  }
}
