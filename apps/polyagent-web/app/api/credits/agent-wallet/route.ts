import { agentWalletGET } from "@/lib/credits/agent-wallet";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return agentWalletGET(request);
}
