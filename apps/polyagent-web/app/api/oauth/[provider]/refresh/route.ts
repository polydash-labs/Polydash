import { handleRefresh } from "@/lib/oauth-broker";

export const runtime = "nodejs";

export function POST(request: Request, context: { params: Promise<{ provider: string }> }) {
  return context.params.then(({ provider }) => handleRefresh(request, provider, process.env));
}
