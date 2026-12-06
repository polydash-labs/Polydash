import { handleStatus } from "@/lib/oauth-broker";

export const runtime = "nodejs";

export function GET(_request: Request, context: { params: Promise<{ provider: string }> }) {
  return context.params.then(({ provider }) => handleStatus(provider, process.env));
}