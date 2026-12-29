#!/usr/bin/env node
/**
 * Build the Satoshi watchlist: every coinbase output in Bitcoin blocks 0..END
 * (default END = 100,000, mined 2010-12-29 — the Satoshi era).
 *
 * Source: mempool.space (primary) with Blockstream (blockstream.info) as
 * fallback. No key, no paid service. ~107k API calls at the default
 * concurrency of 8 — roughly 25–40 minutes for the full range.
 *
 * Output: lib/agents-api/v2/satoshi-watchlist.json — one entry per coinbase
 * output: [txid, vout, minedHeight, address|null, sats]. The address for a
 * P2PK output is DERIVED locally from the public key in the script
 * (mempool.space returns no address for P2PK) as the conventional P2PKH
 * address of that key — the address block explorers show for Satoshi-era
 * outputs. Nothing here is trusted: every block must contribute exactly one
 * coinbase tx or the run fails, and the manifest records the counts.
 *
 * Resume: progress is checkpointed per batch (120 blocks) to
 * data/satoshi-watchlist-progress.json and results append to
 * data/satoshi-watchlist.jsonl, so an interrupted run resumes where it left
 * off. Use --fresh to start over.
 *
 * Usage:
 *   node scripts/build-satoshi-watchlist.mjs [--end 100000] [--concurrency 8]
 *   node scripts/build-satoshi-watchlist.mjs --smoke   # blocks 0..999, test paths
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'data');
const PROGRESS_PATH = join(DATA_DIR, 'satoshi-watchlist-progress.json');
const JSONL_PATH = join(DATA_DIR, 'satoshi-watchlist.jsonl');
const OUT_PATH = join(ROOT, 'lib', 'agents-api', 'v2', 'satoshi-watchlist.json');
const MANIFEST_PATH = join(DATA_DIR, 'satoshi-watchlist-manifest.json');

const MEMPOOL = 'https://mempool.space/api';
const BLOCKSTREAM = 'https://blockstream.info/api';
const UA = { 'user-agent': 'Polypad/2.7 (+https://polypad.family)' };

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args.set(a.slice(2), process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : '1');
}
const SMOKE = args.has('smoke');
const END = SMOKE ? 999 : Number(args.get('end') ?? 100000);
const CONCURRENCY = Number(args.get('concurrency') ?? 12);
const BATCH_BLOCKS = 120; // 8 chunk-starts x 15 blocks per /v1/blocks call
const FRESH = args.has('fresh');
const OUT = SMOKE ? join(DATA_DIR, 'satoshi-watchlist-smoke.json') : OUT_PATH;
const MANIFEST = SMOKE ? join(DATA_DIR, 'satoshi-watchlist-smoke-manifest.json') : MANIFEST_PATH;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, attempts = 3) {
  let lastErr = null;
  for (let a = 0; a < attempts; a++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(45_000) });
      if (res.status === 429) {
        const wait = Number(res.headers.get('retry-after') ?? 2) * 1000;
        await sleep(Math.min(wait, 10_000));
        continue;
      }
      if (res.status >= 500) {
        await sleep(1000 * (a + 1));
        continue;
      }
      if (res.status !== 200) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await sleep(1000 * (a + 1));
    }
  }
  throw lastErr ?? new Error(`fetch failed: ${url}`);
}

/** Fetch from mempool.space, then Blockstream on repeated failure. */
async function fetchBoth(path) {
  try {
    return await fetchJson(`${MEMPOOL}${path}`);
  } catch (e) {
    console.warn(`  mempool.space failed for ${path} (${e.message}); trying Blockstream`);
    return await fetchJson(`${BLOCKSTREAM}${path}`, 2);
  }
}

// ---------------------------------------------------------------- address derivation

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Encode(buf) {
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of buf) {
    if (b !== 0) break;
    out = '1' + out;
  }
  return out || '1';
}

/** P2PKH address of a public key: Base58Check(0x00 || RIPEMD160(SHA256(pubkey))). */
export function p2pkhAddress(pubkeyHex) {
  const pub = Buffer.from(pubkeyHex, 'hex');
  const sha = createHash('sha256').update(pub).digest();
  const ripe = createHash('ripemd160').update(sha).digest();
  const payload = Buffer.concat([Buffer.from([0x00]), ripe]);
  const check = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().slice(0, 4);
  return base58Encode(Buffer.concat([payload, check]));
}

/** Address for one coinbase output: API address when present, derived for P2PK, else null. */
function outputAddress(vout) {
  if (typeof vout.scriptpubkey_address === 'string' && vout.scriptpubkey_address !== '') return vout.scriptpubkey_address;
  if (vout.scriptpubkey_type === 'p2pk' && typeof vout.scriptpubkey === 'string') {
    // script: <push 0x41|0x21><pubkey><OP_CHECKSIG 0xac>
    const hex = vout.scriptpubkey;
    const push = parseInt(hex.slice(0, 2), 16);
    const pubkeyHex = hex.slice(2, 2 + push * 2);
    if ((push === 65 || push === 33) && pubkeyHex.length === push * 2 && hex.slice(2 + push * 2, 4 + push * 2) === 'ac') {
      try {
        return p2pkhAddress(pubkeyHex);
      } catch {
        return null;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------- main

async function fetchChunk(startHeight) {
  // 15 blocks, startHeight down to startHeight-14 (fewer near genesis).
  // mempool.space: /v1/blocks/:start (15 blocks). Blockstream's esplora
  // has NO /v1/blocks — its chunk endpoint is /blocks/:start (10 blocks)
  // — so the fallback merges two Blockstream calls to cover the same 15.
  try {
    const blocks = await fetchJson(`${MEMPOOL}/v1/blocks/${startHeight}`);
    if (!Array.isArray(blocks) || blocks.length === 0) throw new Error(`no blocks for start ${startHeight}`);
    return blocks.map((b) => ({ height: b.height, hash: b.id }));
  } catch (e) {
    console.warn(`  mempool.space chunk ${startHeight} failed (${e.message}); trying Blockstream`);
    const a = await fetchJson(`${BLOCKSTREAM}/blocks/${startHeight}`, 2);
    const b = startHeight - 10 >= 0 ? await fetchJson(`${BLOCKSTREAM}/blocks/${startHeight - 10}`, 2) : [];
    const merged = [...(a ?? []), ...(b ?? [])]
      .filter((x) => x && typeof x.height === 'number' && x.height <= startHeight && x.height > startHeight - 15)
      .map((x) => ({ height: x.height, hash: x.id }));
    const seen = new Map(merged.map((m) => [m.height, m]));
    const out = [...seen.values()].sort((x, y) => y.height - x.height);
    if (out.length === 0) throw new Error(`Blockstream returned no blocks for start ${startHeight}`);
    return out;
  }
}

/** Chunk fetch with retries across both sources; throws only when exhausted. */
async function fetchChunkRetry(startHeight) {
  let lastErr = null;
  for (let a = 0; a < 3; a++) {
    try {
      return await fetchChunk(startHeight);
    } catch (e) {
      lastErr = e;
      await sleep(2000 * (a + 1));
    }
  }
  throw lastErr;
}

async function fetchCoinbaseOutputs(block) {
  const txs = await fetchBoth(`/block/${block.hash}/txs/0`);
  if (!Array.isArray(txs) || txs.length === 0) throw new Error(`no txs for block ${block.height}`);
  const coinbase = txs[0];
  if (!coinbase?.vin?.[0]?.is_coinbase) throw new Error(`first tx of block ${block.height} is not coinbase`);
  return (coinbase.vout ?? []).map((v, i) => ({
    txid: coinbase.txid,
    vout: i,
    height: block.height,
    address: outputAddress(v),
    sats: typeof v.value === 'number' ? v.value : 0,
    type: v.scriptpubkey_type ?? null,
  }));
}

async function mapPool(items, size, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  mkdirSync(DATA_DIR, { recursive: true });
  const startedAt = Date.now();
  let doneThrough = -1;
  let totalOutputs = 0;
  let totalSats = 0n;
  let p2pk = 0;
  let nullAddr = 0;
  let multiOut = 0;
  const failures = [];

  if (!FRESH && existsSync(PROGRESS_PATH) && existsSync(JSONL_PATH) && !SMOKE) {
    try {
      const p = JSON.parse(readFileSync(PROGRESS_PATH, 'utf8'));
      if (p.end === END) {
        doneThrough = p.doneThroughHeight;
        totalOutputs = p.outputs;
        totalSats = BigInt(p.totalSats);
        p2pk = p.p2pk;
        nullAddr = p.nullAddr;
        multiOut = p.multiOut;
        console.log(`resuming: done through height ${doneThrough}, ${totalOutputs} outputs so far`);
      }
    } catch {
      console.log('progress file unreadable; starting fresh');
    }
  } else if (FRESH) {
    for (const f of [PROGRESS_PATH, JSONL_PATH]) if (existsSync(f)) rmSync(f);
  }

  const t0 = Date.now();
  // Batches of 120 heights, ascending. Each batch: 8 chunk-list fetches,
  // then the 120 coinbase fetches, pooled.
  for (let batchStart = Math.floor((doneThrough + 1) / BATCH_BLOCKS) * BATCH_BLOCKS; batchStart <= END; batchStart += BATCH_BLOCKS) {
    const batchEnd = Math.min(batchStart + BATCH_BLOCKS - 1, END);
    if (batchEnd <= doneThrough) continue;
    const chunkStarts = [];
    for (let s = batchEnd; s >= batchStart; s -= 15) chunkStarts.push(s);
    // Chunk lists come back newest-first; collect all blocks in the batch.
    // A failed chunk phase retries the batch once, then exits non-zero
    // with progress saved (resume re-runs this batch) — never skip blocks.
    let chunks;
    try {
      chunks = await mapPool(chunkStarts, CONCURRENCY, fetchChunkRetry);
    } catch (e) {
      console.warn(`batch ${batchStart}..${batchEnd} chunk fetch failed (${e.message}); retrying once after 10s`);
      await sleep(10_000);
      try {
        chunks = await mapPool(chunkStarts, CONCURRENCY, fetchChunkRetry);
      } catch (e2) {
        console.error(`FATAL: batch ${batchStart}..${batchEnd} chunk fetch failed twice (${e2.message}). Progress saved through ${doneThrough}; re-run to resume.`);
        process.exit(1);
      }
    }
    const blocks = chunks.flat().filter((b) => b.height >= batchStart && b.height <= batchEnd);
    blocks.sort((a, b) => a.height - b.height);
    if (blocks.length !== batchEnd - batchStart + 1) {
      throw new Error(`batch ${batchStart}..${batchEnd}: got ${blocks.length} blocks, expected ${batchEnd - batchStart + 1}`);
    }
    const perBlock = await mapPool(blocks, CONCURRENCY, async (b) => {
      try {
        return await fetchCoinbaseOutputs(b);
      } catch (e) {
        failures.push({ height: b.height, hash: b.hash, error: String(e?.message ?? e) });
        return null;
      }
    });
    let lines = '';
    for (let i = 0; i < perBlock.length; i++) {
      const outs = perBlock[i];
      if (outs === null) continue;
      if (outs.length > 1) multiOut++;
      for (const o of outs) {
        if (o.type === 'p2pk') p2pk++;
        if (o.address === null) nullAddr++;
        totalSats += BigInt(o.sats);
        lines += JSON.stringify([o.txid, o.vout, o.height, o.address, o.sats]) + '\n';
      }
      totalOutputs += outs.length;
    }
    if (lines) appendFileSync(JSONL_PATH, lines);
    doneThrough = batchEnd;
    writeFileSync(
      PROGRESS_PATH,
      JSON.stringify({ end: END, doneThroughHeight: doneThrough, outputs: totalOutputs, totalSats: totalSats.toString(), p2pk, nullAddr, multiOut, failures, updatedAt: new Date().toISOString() }, null, 2),
    );
    const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
    console.log(`height ${doneThrough}/${END} — ${totalOutputs} outputs, ${failures.length} failures, ${elapsed}s elapsed`);
  }

  if (failures.length > 0) {
    console.error(`FAILED: ${failures.length} blocks could not be read (see manifest). Enumeration is incomplete — do not ship.`);
    writeFileSync(MANIFEST, JSON.stringify({ generatedAt: new Date().toISOString(), end: END, complete: false, failures, durationMs: Date.now() - startedAt }, null, 2));
    process.exit(1);
  }

  // Assemble the final JSON array from the jsonl.
  const rows = readFileSync(JSONL_PATH, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  rows.sort((a, b) => a[2] - b[2] || (a[0] < b[0] ? -1 : 1) || a[1] - b[1]);
  if (rows.length !== totalOutputs) throw new Error(`row count mismatch: ${rows.length} vs ${totalOutputs}`);
  const tmp = `${OUT}.tmp`;
  writeFileSync(tmp, JSON.stringify(rows));
  renameSync(tmp, OUT);
  const sha256 = createHash('sha256').update(readFileSync(OUT)).digest('hex');
  const manifest = {
    generatedAt: new Date().toISOString(),
    source: 'mempool.space primary, blockstream.info fallback',
    startHeight: 0,
    endHeight: END,
    blocksScanned: END + 1,
    coinbaseOutputs: rows.length,
    totalBtc: Number(totalSats) / 1e8,
    p2pkOutputs: p2pk,
    nullAddressOutputs: nullAddr,
    multiOutputCoinbases: multiOut,
    failures: [],
    complete: true,
    outFile: OUT,
    sha256,
    durationMs: Date.now() - startedAt,
  };
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
  console.log(`DONE: ${rows.length} coinbase outputs, blocks 0..${END}, ${manifest.totalBtc} BTC total, sha256 ${sha256.slice(0, 16)}…`);
  console.log(`wrote ${OUT} + manifest ${MANIFEST}`);
}

// Only run when executed directly (importing the file for p2pkhAddress
// in tests must not start the enumeration).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error('FATAL', e);
    process.exit(1);
  });
}
