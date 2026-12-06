import { handleStart } from "@/lib/oauth-broker";

export const runtime = "nodejs";

export function GET(request: Request, context: { params: Promise<{ provider: string }> }) {
  return context.params.then(({ provider }) => handleStart(request, provider, process.env));
}
