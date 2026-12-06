import { handleRedeem } from "@/lib/oauth-broker";

export const runtime = "nodejs";

export function POST(request: Request, context: { params: Promise<{ provider: string }> }) {
  return context.params.then(({ provider }) => handleRedeem(request, provider, process.env));
}
