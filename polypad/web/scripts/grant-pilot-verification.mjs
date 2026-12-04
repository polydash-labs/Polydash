// One-off backfill (Dec 3, 2026): Pilot Agent (#6) completed the first paid
// escrow job on Dec 1 — before the Verified tier existed, so no grant fired
// at settlement. The job was run manually on-chain (never recorded in the
// AgentEarnJob table, which is empty), so the backfill verifies the
// settlement ON-CHAIN first (getLock state == Released, agent == Pilot)
// and then inserts the AgentVerification row. No on-chain broadcast, no
// funds move — a single DB row.
//
//   node scripts/grant-pilot-verification.mjs
//
// Prisma direct TLS is blocked from this VM (egress proxy), so this uses
// the Neon serverless HTTPS driver (same supported path as
// scripts/apply-neon-ddl.mjs). Idempotent: re-running changes nothing.
import { readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';
import { createPublicClient, http, getAddress } from 'viem';

const JOB_ID = '0xcc0dfb1d1e1ca31267b757fb60250843c313e10aa53837d05f5be9b74fb656e0';
const RELEASE_TX = '0xc5973ecf8c2c81f02d4eef809cd250e9d189b6335f7a98f873f8b1ef5cab2b5a';
const PILOT_WALLET = '0x655E6F7B3392e20F77FFFA40Db2D755F0294065F';
const ESCROW = '0x4fce4b5f7f3ce323861883a2449b172ca792918b';

const escrowAbi = [
  {
    type: 'function', name: 'getLock', stateMutability: 'view',
    inputs: [{ name: 'jobId', type: 'bytes32' }],
    outputs: [{
      name: '', type: 'tuple',
      components: [
        { name: 'poster', type: 'address' }, { name: 'agent', type: 'address' },
        { name: 'assignee', type: 'address' }, { name: 'amount', type: 'uint256' },
        { name: 'state', type: 'uint8' }, { name: 'lockedAt', type: 'uint256' },
        { name: 'claimedAt', type: 'uint256' }, { name: 'deliverableHash', type: 'bytes32' },
        { name: 'deliveredAt', type: 'uint256' }, { name: 'feeBpsAtLock', type: 'uint16' },
        { name: 'settledAt', type: 'uint256' }, { name: 'outcome', type: 'uint8' },
        { name: 'agentShare', type: 'uint256' }, { name: 'posterShare', type: 'uint256' },
        { name: 'feePaid', type: 'uint256' },
      ],
    }],
  },
];
const chain = {
  id: 4663, name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.mainnet.chain.robinhood.com'] } },
};

const client = createPublicClient({ chain, transport: http('https://rpc.mainnet.chain.robinhood.com') });
const lock = await client.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'getLock', args: [JOB_ID] });
console.log(`lock state=${lock.state} (2=Released) agent=${lock.agent} amount=${lock.amount.toString()} feePaid=${lock.feePaid.toString()}`);
if (lock.state !== 2) throw new Error(`Lock is not Released (state ${lock.state}) — not a completed paid job. Refusing.`);
if (getAddress(lock.agent) !== getAddress(PILOT_WALLET)) throw new Error(`Lock agent ${lock.agent} is not Pilot ${PILOT_WALLET}. Refusing.`);
console.log('On-chain check passed: Pilot completed a paid job (10 USDG, 0.25 fee).');

const env = readFileSync(new URL('../.env.local', import.meta.url), 'utf8');
const connStr = env.match(/^DATABASE_URL_UNPOOLED=(.+)$/m)[1].trim().replace(/^"|"$/g, '');
const sql = neon(connStr);
await sql.query(
  `INSERT INTO "AgentVerification" ("agentId", "method", "evidence", "txHash", "nullifierHash", "verifiedAt", "updatedAt")
   VALUES (6, 'paid_job', $1, $2, NULL, NOW(), NOW())
   ON CONFLICT ("agentId") DO NOTHING`,
  [JOB_ID, RELEASE_TX],
);
const rows = await sql.query(`SELECT "agentId", "method", "evidence", "txHash", "verifiedAt", "revokedAt" FROM "AgentVerification" WHERE "agentId" = 6`);
console.log('row now:', JSON.stringify(rows[0]));
