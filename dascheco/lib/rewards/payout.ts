import { createWalletClient, http, isHex, type Abi, type Hash } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { prisma } from '../db'
import { robinhoodChain } from '../staking'
import { RPC_URL, rewardsClient } from './chain'
import { decryptSecret } from './secure'

export function normalizeKey(input: string): `0x${string}` {
  const k = input.trim().startsWith('0x') ? input.trim() : `0x${input.trim()}`
  if (!isHex(k) || k.length !== 66) throw new Error('Private key must be 64 hex characters')
  return k as `0x${string}`
}

async function payoutAccount() {
  const cfg = await prisma.rewardConfig.findUnique({ where: { id: 'singleton' } })
  if (!cfg?.encryptedKey) throw new Error('Reward wallet is not connected')
  return privateKeyToAccount(normalizeKey(decryptSecret(cfg.encryptedKey)))
}

export async function payoutBalance(address: string) {
  return rewardsClient.getBalance({ address: address as `0x${string}` })
}

// Serialize sends within this server instance so nonces never collide.
let queue: Promise<unknown> = Promise.resolve()

export function sendEth(to: string, amountWei: bigint): Promise<Hash> {
  return sendTx({ to: to as `0x${string}`, value: amountWei })
}

/** Call a contract function from the reward wallet (it only pays gas). */
export function sendContractCall(to: `0x${string}`, abi: Abi, functionName: string): Promise<Hash> {
  return sendTx({ to, abi, functionName })
}

type TxReq = { to: `0x${string}`; value?: bigint; abi?: Abi; functionName?: string }

function sendTx(req: TxReq): Promise<Hash> {
  const run = async () => {
    const account = await payoutAccount()
    const wallet = createWalletClient({ account, chain: robinhoodChain, transport: http(RPC_URL, { timeout: 30_000 }) })
    let lastErr: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const nonce = await rewardsClient.getTransactionCount({ address: account.address, blockTag: 'pending' })
        if (req.abi && req.functionName) {
          return await wallet.writeContract({ address: req.to, abi: req.abi, functionName: req.functionName, nonce })
        }
        return await wallet.sendTransaction({ to: req.to, value: req.value ?? 0n, nonce })
      } catch (e) {
        lastErr = e
        const msg = String((e as Error)?.message || '').toLowerCase()
        if (!msg.includes('nonce') && !msg.includes('replacement')) break
        await new Promise((r) => setTimeout(r, 700))
      }
    }
    throw lastErr
  }
  const p = queue.then(run, run)
  queue = p.catch(() => undefined)
  return p
}
