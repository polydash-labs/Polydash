import { createPublicClient, http } from 'viem'
import { robinhoodChain } from '../staking'

export const RPC_URL = robinhoodChain.rpcUrls.default.http[0]
export const rewardsClient = createPublicClient({
  chain: robinhoodChain,
  transport: http(RPC_URL, { timeout: 30_000, retryCount: 6, retryDelay: 1000 }),
})

export const isAddr = (a: unknown): a is string => typeof a === 'string' && /^0x[a-fA-F0-9]{40}$/.test(a.trim())
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const isRateLimit = (msg: string) => /429|too many requests|rate limit/i.test(msg)

type RpcReq = { method: string; params: unknown[] }
type RpcRes<T> = { id: number; result?: T; error?: { code?: number; message?: string } }

/**
 * Raw JSON-RPC batch call (chunks of `size`). Returns results in input order.
 * Rate-limited or failed items are retried with backoff; items still failing return null.
 */
export async function rpcBatch<T = unknown>(reqs: RpcReq[], size = 25): Promise<(T | null)[]> {
  const out: (T | null)[] = new Array(reqs.length).fill(null)
  for (let i = 0; i < reqs.length; i += size) {
    let pending = reqs.slice(i, i + size).map((r, j) => ({ ...r, id: i + j }))
    for (let attempt = 0; pending.length && attempt < 8; attempt++) {
      if (attempt) await sleep(Math.min(8000, 700 * 2 ** (attempt - 1)))
      try {
        const body = pending.map((r) => ({ jsonrpc: '2.0', id: r.id, method: r.method, params: r.params }))
        const res = await fetch(RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        const json = (await res.json()) as RpcRes<T>[] | RpcRes<T>
        if (!Array.isArray(json)) continue // whole batch rejected (e.g. 429) → retry
        const failed = new Set<number>()
        for (const item of json) {
          if (item.error) failed.add(item.id)
          else out[item.id] = item.result ?? null
        }
        const answered = new Set(json.map((j) => j.id))
        pending = pending.filter((r) => failed.has(r.id) || !answered.has(r.id))
      } catch {
        // network error → retry
      }
    }
  }
  return out
}
