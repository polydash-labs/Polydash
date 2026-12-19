/**
 * Parses a /sign link. The link carries intent only (an action and its parameters), never calldata.
 * Every value is validated again by the API; this only rejects links that are clearly malformed.
 */
import { payTokenSymbols } from '@/lib/agents/pay-tokens';
export const SIGN_ACTIONS = ['buy', 'sell', 'swap', 'nft-buy', 'nft-mint', 'nft-create', 'fund-create', 'fund-mint', 'fund-mint-from-earnings', 'fund-redeem', 'token-launch', 'longbow-supply', 'longbow-borrow', 'longbow-repay', 'longbow-add-collateral', 'longbow-withdraw-collateral', 'longbow-close', 'longbow-multiply', 'longbow-stake-bow', 'longbow-claim-rebate', 'morpho-supply', 'morpho-borrow', 'morpho-repay', 'morpho-add-collateral', 'morpho-withdraw-collateral', 'morpho-close', 'pay-agent', 'settle', 'earn-lock', 'earn-claim', 'stake-stake', 'stake-unstake', 'stake-claim', 'stake-create-pool', 'liquidity-create-pool', 'liquidity-add', 'liquidity-remove', 'liquidity-claim-fees'] as const;
export type SignAction = (typeof SIGN_ACTIONS)[number];

const COMMON = ['v', 'a', 'f', 'ref', 'c', 'h', 'r'];
const PARAMS: Record<SignAction, string[]> = {
  buy: ['t', 'amt', 'sl'],
  sell: ['t', 'amt', 'pct', 'sl'],
  swap: ['ti', 'to', 'amt', 'sl', 'ag', 'ch'],
  'nft-buy': ['l'],
  'nft-mint': ['col', 'q'],
  'nft-create': ['n', 's', 'img', 'd', 'bu', 'ms', 'mp', 'rb', 'mw', 'cw', 'fb'],
  'fund-create': ['fx', 'tpl', 'n', 's', 'mp', 'rc', 'ef', 'sk', 'rd', 'img', 'bu', 'ch'],
  'fund-mint': ['fund', 'q', 'ch'],
  'fund-mint-from-earnings': ['fund', 'q', 'amt', 'sl', 'ag', 'ch'],
  'fund-redeem': ['fund', 'ids', 'ch'],
  'token-launch': ['p'],
  'longbow-supply': ['v', 'amt'],
  'longbow-borrow': ['m', 'amt', 'col'],
  'longbow-repay': ['m', 'amt', 'all'],
  'longbow-add-collateral': ['m', 'amt'],
  'longbow-withdraw-collateral': ['m', 'amt', 'all'],
  'longbow-close': ['m'],
  'longbow-multiply': ['m', 'amt', 'col', 'sl'],
  'longbow-stake-bow': ['amt'],
  'longbow-claim-rebate': ['ep'],
  'morpho-supply': ['mid', 'amt', 'ch'],
  'morpho-borrow': ['mid', 'amt', 'col', 'ch'],
  'morpho-repay': ['mid', 'amt', 'all', 'ch'],
  'morpho-add-collateral': ['mid', 'amt', 'ch'],
  'morpho-withdraw-collateral': ['mid', 'amt', 'all', 'ch'],
  'morpho-close': ['mid', 'ch'],
  'pay-agent': ['to', 'amt', 'n', 'ch', 'tk'],
  settle: ['inv', 'sym', 'mode', 'ch'],
  'earn-lock': ['job'],
  'earn-claim': ['job'],
  // Staking amounts ride as decimals (token units), not base units — the
  // API parses them with parseUnits, so the rebuild is byte-identical.
  'stake-stake': ['pool', 'amt'],
  'stake-unstake': ['pool', 'amt', 'all'],
  'stake-claim': ['pool'],
  'stake-create-pool': ['st', 'rt', 'ramt', 'd', 'fee', 'n', 'stt', 'desc', 'cap'],
  // DLMM (Dynamic Liquidity Market Maker) actions.
  'liquidity-create-pool': ['tx', 'ty', 'bs', 'ai'],
  'liquidity-add': ['tx', 'ty', 'bs', 'sh', 'rb', 'ax', 'ay', 'sl'],
  'liquidity-remove': ['pool', 'pct'],
  'liquidity-claim-fees': ['pool'],
};

export type ParsedLink =
  | {
      ok: true;
      action: SignAction;
      /** Path segment for POST /api/agents/v2/prepare/<path>. */
      path: string;
      /** Body without from / ref / confirmLarge. */
      body: Record<string, unknown>;
      /** Chain the action runs on. 'hood' unless the link names Arbitrum (swap and pay-agent). */
      chain: 'hood' | 'arbitrum';
      ref: string;
      client: string | null;
      chatCode: string | null;
      preparedFor: string | null;
      /** Optional https:// link back to the agent's flow, shown after the transaction confirms. */
      returnUrl: string | null;
      /** Addresses named in the link itself. */
      linkAddresses: string[];
    }
  | { ok: false; error: string; keyMaterial?: boolean };

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^\d{1,40}$/;
const REF = /^[a-z0-9_-]{1,24}$/;
const CLIENT = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * A return link is only ever an https:// URL, at most 2048 characters. Same rule as the API's
 * validReturnUrl — anything else is rejected with the link, so a bad return address can never
 * smuggle the user somewhere unexpected. Shared with the /sign?connect=1 flow.
 */
export function validReturnUrlParam(v: string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  if (v.length === 0 || v.length > 2048 || /\s/.test(v)) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !!u.hostname ? v : null;
  } catch {
    return null;
  }
}
const KEY_NAME = /priv|secret|seed|mnemonic|phrase|keystore|pk$|^key$|_key|key_/i;
const KEY_VALUE = /^(0x)?[0-9a-fA-F]{64}$/;

function intIn(v: string, min: number, max: number): number | null {
  if (!/^\d{1,9}$/.test(v)) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}

function fromBase64Url(s: string): string | null {
  try {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function parseSignLink(sp: URLSearchParams): ParsedLink {
  const keys = Array.from(sp.keys());
  if (keys.length === 0) return { ok: false, error: 'This page needs a signing link from a chat agent. Nothing to show.' };

  // A field named like a key or seed phrase, or a value shaped like a private key: ignore the whole link.
  // Exceptions: `mid` is a Morpho marketId (64 hex by construction) and `job` is an agent-earn jobId
  // (0x + 64 hex by construction) — both are lookup keys, never signing material, and the
  // per-action case below validates each as exactly 0x + 64 hex. Any other 64-hex value still trips this.
  for (const [k, v] of sp) {
    if (KEY_NAME.test(k) || (k !== 'mid' && k !== 'job' && KEY_VALUE.test(v.trim()))) {
      return { ok: false, keyMaterial: true, error: 'This link contains a field that looks like a private key or seed phrase. It was ignored. Polypad never needs a private key or seed phrase, and nothing was sent.' };
    }
  }
  if (new Set(keys).size !== keys.length) return { ok: false, error: 'This link repeats a parameter. Ask the chat for a new link.' };
  if (sp.get('v') !== '1') return { ok: false, error: 'This link version is not supported. Ask the chat for a new link.' };

  const a = sp.get('a') ?? '';
  if (!(SIGN_ACTIONS as readonly string[]).includes(a)) return { ok: false, error: 'This link names an unknown action. Ask the chat for a new link.' };
  const action = a as SignAction;
  const allowed = new Set([...COMMON, ...PARAMS[action]]);
  const unknown = keys.filter((k) => !allowed.has(k));
  if (unknown.length) return { ok: false, error: `This link has a parameter this page does not accept (${unknown.slice(0, 3).join(', ').slice(0, 60)}). Ask the chat for a new link.` };

  const bad = (what: string): ParsedLink => ({ ok: false, error: `This link has a malformed value: ${what}. Ask the chat for a new link.` });
  const get = (k: string) => {
    const v = sp.get(k);
    return v === null || v.trim() === '' ? undefined : v.trim();
  };

  const ref = get('ref') ?? 'grok';
  if (!REF.test(ref)) return bad('ref');
  const client = get('c') ?? null;
  if (client !== null && !CLIENT.test(client)) return bad('c');
  const h = get('h') ?? null;
  if (h !== null && !/^[0-9a-fA-F]{12}$/.test(h)) return bad('h');
  // Return link: https:// only, same rule as the API's validReturnUrl. Anything else is rejected
  // with the link, so a bad return address can never smuggle the user somewhere unexpected.
  const r = get('r') ?? null;
  if (r !== null && validReturnUrlParam(r) === null) return bad('r');
  const f = get('f') ?? null;
  if (f !== null && !ADDR.test(f)) return bad('f');

  const linkAddresses: string[] = [];
  const addr = (k: string, required = true): string | undefined | null => {
    const v = get(k);
    if (v === undefined) return required ? null : undefined;
    if (!ADDR.test(v)) return null;
    linkAddresses.push(v);
    return v;
  };
  const slip = (): number | undefined | null => {
    const v = get('sl');
    if (v === undefined) return undefined;
    return intIn(v, 0, 10_000);
  };

  let path: string = action;
  const body: Record<string, unknown> = {};
  // The chain the action runs on. Hood unless the link names Arbitrum
  // (swap, pay-agent, and the fund actions — every other action is
  // Hood-only and has no `ch`).
  let chain: 'hood' | 'arbitrum' = 'hood';
  // Shared `ch` parse for the chain-aware actions: validates the value,
  // sets the link chain, and carries it in the rebuild body.
  const chainParam = (): 'hood' | 'arbitrum' | undefined | null => {
    const ch = get('ch');
    if (ch !== undefined && ch !== 'hood' && ch !== 'arbitrum') return null;
    if (ch === 'arbitrum') chain = 'arbitrum';
    return ch;
  };

  switch (action) {
    case 'buy': {
      const t = addr('t');
      if (!t) return bad('t');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      const sl = slip();
      if (sl === null) return bad('sl');
      Object.assign(body, { token: t, amountWei: amt }, sl !== undefined ? { slippageBps: sl } : {});
      break;
    }
    case 'sell': {
      const t = addr('t');
      if (!t) return bad('t');
      const amt = get('amt');
      const pct = get('pct');
      if ((amt === undefined) === (pct === undefined)) return bad('amt or pct (exactly one)');
      if (amt !== undefined) {
        if (!UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
        body.amount = amt;
      } else {
        const p = intIn(pct!, 1, 100);
        if (p === null) return bad('pct');
        body.percentOfBalance = p;
      }
      const sl = slip();
      if (sl === null) return bad('sl');
      body.token = t;
      if (sl !== undefined) body.slippageBps = sl;
      break;
    }
    case 'swap': {
      // path stays 'swap' -> POST /api/agents/v2/prepare/swap. The venue is
      // pinned in the link (ag) so the page rebuilds this same route, and
      // the chain (ch) so it rebuilds on the same chain.
      const ti = addr('ti');
      if (!ti) return bad('ti');
      const to = addr('to');
      if (!to) return bad('to');
      if (ti.toLowerCase() === to.toLowerCase()) return bad('ti and to are the same token');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      const sl = slip();
      if (sl === null) return bad('sl');
      const ag = get('ag');
      if (ag !== undefined && ag !== 'velora' && ag !== 'kyberswap' && ag !== 'bitget' && ag !== 'uniswap') return bad('ag');
      const ch = get('ch');
      if (ch !== undefined && ch !== 'hood' && ch !== 'arbitrum') return bad('ch');
      if (ch === 'arbitrum') chain = 'arbitrum';
      Object.assign(body, { tokenIn: ti, tokenOut: to, amountIn: amt }, sl !== undefined ? { slippageBps: sl } : {}, ag !== undefined ? { aggregator: ag } : {}, ch !== undefined ? { chain: ch } : {});
      break;
    }
    case 'nft-buy': {
      const l = intIn(get('l') ?? '', 1, 999_999_999);
      if (l === null) return bad('l');
      body.listingId = l;
      break;
    }
    case 'nft-mint': {
      path = 'nft-buy';
      const col = addr('col');
      if (!col) return bad('col');
      body.collection = col;
      const q = get('q');
      if (q !== undefined) {
        const n = intIn(q, 1, 50);
        if (n === null) return bad('q');
        body.quantity = n;
      }
      break;
    }
    case 'nft-create': {
      const n = get('n');
      const s = get('s');
      if (!n || n.length > 64) return bad('n');
      if (!s || s.length > 10) return bad('s');
      body.name = n;
      body.symbol = s;
      const img = get('img');
      if (!img || img.length > 512 || !/^(https:\/\/|ipfs:\/\/)/.test(img)) return bad('img');
      body.imageUri = img;
      const d = get('d');
      if (d !== undefined) {
        if (d.length > 500) return bad('d');
        body.description = d;
      }
      const bu = get('bu');
      if (bu !== undefined) {
        if (bu.length > 512 || !/^(https:\/\/|ipfs:\/\/)/.test(bu)) return bad('bu');
        body.baseURI = bu;
      }
      const ms = get('ms');
      if (ms !== undefined) {
        const x = intIn(ms, 1, 10_000);
        if (x === null) return bad('ms');
        body.maxSupply = x;
      }
      const mp = get('mp');
      if (mp !== undefined) {
        if (!UINT.test(mp)) return bad('mp');
        body.mintPriceWei = mp;
      }
      for (const [k, field, max] of [['rb', 'royaltyBps', 1500], ['mw', 'maxPerWallet', 1000], ['cw', 'commitWindow', 2_592_000], ['fb', 'floorBps', 5000]] as const) {
        const v = get(k);
        if (v === undefined) continue;
        const x = intIn(v, 0, max);
        if (x === null) return bad(k);
        body[field] = x;
      }
      break;
    }
    case 'fund-create': {
      const fx = get('fx');
      if (fx !== undefined) {
        if (fx !== 'phase6' && fx !== 'phase3') return bad('fx');
        body.factory = fx;
      }
      const tpl = get('tpl');
      if (tpl !== undefined) {
        const n = intIn(tpl, 1, 1000);
        if (n === null) return bad('tpl');
        body.templateId = n;
      }
      const n = get('n');
      const s = get('s');
      if (!n || n.length > 64) return bad('n');
      if (!s || s.length > 16) return bad('s');
      body.name = n;
      body.symbol = s;
      for (const [k, field] of [['mp', 'mintPriceWei'], ['rc', 'raiseCapWei']] as const) {
        const v = get(k);
        if (v === undefined) continue;
        if (!UINT.test(v)) return bad(k);
        body[field] = v;
      }
      for (const [k, field, max] of [['ef', 'entryFeeBps', 10_000], ['sk', 'minSkinBps', 10_000], ['rd', 'raiseDurationSeconds', 100_000_000]] as const) {
        const v = get(k);
        if (v === undefined) continue;
        const x = intIn(v, 0, max);
        if (x === null) return bad(k);
        body[field] = x;
      }
      for (const [k, field] of [['img', 'imageUri'], ['bu', 'baseURI']] as const) {
        const v = get(k);
        if (v === undefined) continue;
        if (v.length > 512 || !/^(https:\/\/|ipfs:\/\/)/.test(v)) return bad(k);
        body[field] = v;
      }
      const ch = chainParam();
      if (ch === null) return bad('ch');
      if (ch !== undefined) body.chain = ch;
      break;
    }
    case 'fund-mint': {
      const fund = addr('fund');
      if (!fund) return bad('fund');
      body.fund = fund;
      const q = get('q');
      if (q !== undefined) {
        const n = intIn(q, 1, 10_000);
        if (n === null) return bad('q');
        body.quantity = n;
      }
      const ch = chainParam();
      if (ch === null) return bad('ch');
      if (ch !== undefined) body.chain = ch;
      break;
    }
    case 'fund-mint-from-earnings': {
      // path stays 'fund-mint-from-earnings' -> POST /api/agents/v2/prepare/fund-mint-from-earnings.
      // The USDG amount (amt), slippage (sl) and venue (ag) are pinned in
      // the link so the page rebuilds this same sizing instead of re-sizing
      // from the spot price at sign time.
      const fund = addr('fund');
      if (!fund) return bad('fund');
      body.fund = fund;
      const q = get('q');
      if (q !== undefined) {
        const n = intIn(q, 1, 10_000);
        if (n === null) return bad('q');
        body.quantity = n;
      }
      const amt = get('amt');
      if (amt !== undefined) {
        if (!UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
        body.amountIn = amt;
      }
      const sl = slip();
      if (sl === null) return bad('sl');
      if (sl !== undefined) body.slippageBps = sl;
      const ag = get('ag');
      if (ag !== undefined && ag !== 'velora' && ag !== 'kyberswap' && ag !== 'bitget' && ag !== 'uniswap') return bad('ag');
      if (ag !== undefined) body.aggregator = ag;
      const ch = chainParam();
      if (ch === null) return bad('ch');
      if (ch !== undefined) body.chain = ch;
      break;
    }
    case 'fund-redeem': {
      const fund = addr('fund');
      if (!fund) return bad('fund');
      body.fund = fund;
      const ids = get('ids');
      if (ids !== undefined) {
        if (!/^\d{1,40}(,\d{1,40}){0,199}$/.test(ids)) return bad('ids');
        body.ids = ids.split(',');
      }
      const ch = chainParam();
      if (ch === null) return bad('ch');
      if (ch !== undefined) body.chain = ch;
      break;
    }
    case 'token-launch': {
      const p = get('p');
      if (!p || p.length > 12_000 || !/^[A-Za-z0-9_-]+$/.test(p)) return bad('p');
      const text = fromBase64Url(p);
      if (text === null) return bad('p');
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { return bad('p'); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return bad('p');
      const obj = parsed as Record<string, unknown>;
      for (const k of Object.keys(obj)) {
        if (KEY_NAME.test(k) || k === 'from' || k === 'ref') {
          if (KEY_NAME.test(k)) return { ok: false, keyMaterial: true, error: 'This link contains a field that looks like a private key or seed phrase. It was ignored. Polypad never needs a private key or seed phrase, and nothing was sent.' };
          delete obj[k];
        }
      }
      Object.assign(body, obj);
      break;
    }
    case 'longbow-supply': {
      // path stays 'longbow-supply' -> POST /api/agents/v2/prepare/longbow-supply.
      const v = get('v');
      if (!v || !/^[A-Za-z0-9_-]{1,32}$/.test(v)) return bad('v');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      Object.assign(body, { vault: v, amount: amt });
      break;
    }
    case 'longbow-borrow': {
      const m = get('m');
      if (!m || !/^[A-Za-z0-9_-]{1,32}$/.test(m)) return bad('m');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      const col = get('col');
      if (col !== undefined) {
        if (!UINT.test(col) || BigInt(col) === 0n) return bad('col');
        body.collateralAmount = col;
      }
      Object.assign(body, { market: m, amount: amt });
      break;
    }
    case 'longbow-repay': {
      const m = get('m');
      if (!m || !/^[A-Za-z0-9_-]{1,32}$/.test(m)) return bad('m');
      const amt = get('amt');
      const all = get('all');
      if ((amt === undefined) === (all === undefined)) return bad('amt or all (exactly one)');
      if (amt !== undefined) {
        if (!UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
        body.amount = amt;
      } else {
        if (all !== '1') return bad('all');
        body.all = true;
      }
      body.market = m;
      break;
    }
    case 'longbow-add-collateral': {
      const m = get('m');
      if (!m || !/^[A-Za-z0-9_-]{1,32}$/.test(m)) return bad('m');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      Object.assign(body, { market: m, amount: amt });
      break;
    }
    case 'longbow-withdraw-collateral': {
      const m = get('m');
      if (!m || !/^[A-Za-z0-9_-]{1,32}$/.test(m)) return bad('m');
      const amt = get('amt');
      const all = get('all');
      if ((amt === undefined) === (all === undefined)) return bad('amt or all (exactly one)');
      if (amt !== undefined) {
        if (!UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
        body.amount = amt;
      } else {
        if (all !== '1') return bad('all');
        body.all = true;
      }
      body.market = m;
      break;
    }
    case 'longbow-close': {
      const m = get('m');
      if (!m || !/^[A-Za-z0-9_-]{1,32}$/.test(m)) return bad('m');
      body.market = m;
      break;
    }
    case 'longbow-multiply': {
      const m = get('m');
      if (!m || !/^[A-Za-z0-9_-]{1,32}$/.test(m)) return bad('m');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      const col = get('col');
      if (col !== undefined) {
        if (!UINT.test(col) || BigInt(col) === 0n) return bad('col');
        body.collateralAmount = col;
      }
      const sl = slip();
      if (sl === null) return bad('sl');
      Object.assign(body, { market: m, amount: amt }, sl !== undefined ? { slippageBps: sl } : {});
      break;
    }
    case 'longbow-stake-bow': {
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      body.amount = amt;
      break;
    }
    case 'longbow-claim-rebate': {
      const ep = intIn(get('ep') ?? '', 1, 1_000_000);
      if (ep === null) return bad('ep');
      body.epoch = ep;
      break;
    }
    case 'morpho-supply': {
      // Morpho prepares are Arbitrum-only: the link must carry ch=arbitrum.
      const mid = get('mid');
      if (!mid || !/^0x[0-9a-fA-F]{64}$/.test(mid)) return bad('mid');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      const ch = chainParam();
      if (ch !== 'arbitrum') return bad('ch');
      Object.assign(body, { market: mid, amountBase: amt, chain: ch });
      break;
    }
    case 'morpho-borrow': {
      const mid = get('mid');
      if (!mid || !/^0x[0-9a-fA-F]{64}$/.test(mid)) return bad('mid');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      const col = get('col');
      if (col !== undefined) {
        if (!UINT.test(col) || BigInt(col) === 0n) return bad('col');
        body.collateralAmountBase = col;
      }
      const ch = chainParam();
      if (ch !== 'arbitrum') return bad('ch');
      Object.assign(body, { market: mid, amountBase: amt, chain: ch });
      break;
    }
    case 'morpho-repay': {
      const mid = get('mid');
      if (!mid || !/^0x[0-9a-fA-F]{64}$/.test(mid)) return bad('mid');
      const amt = get('amt');
      const all = get('all');
      if ((amt === undefined) === (all === undefined)) return bad('amt or all (exactly one)');
      if (amt !== undefined) {
        if (!UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
        body.amountBase = amt;
      } else {
        if (all !== '1') return bad('all');
        body.all = true;
      }
      const ch = chainParam();
      if (ch !== 'arbitrum') return bad('ch');
      Object.assign(body, { market: mid, chain: ch });
      break;
    }
    case 'morpho-add-collateral': {
      const mid = get('mid');
      if (!mid || !/^0x[0-9a-fA-F]{64}$/.test(mid)) return bad('mid');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      const ch = chainParam();
      if (ch !== 'arbitrum') return bad('ch');
      Object.assign(body, { market: mid, amountBase: amt, chain: ch });
      break;
    }
    case 'morpho-withdraw-collateral': {
      const mid = get('mid');
      if (!mid || !/^0x[0-9a-fA-F]{64}$/.test(mid)) return bad('mid');
      const amt = get('amt');
      const all = get('all');
      if ((amt === undefined) === (all === undefined)) return bad('amt or all (exactly one)');
      if (amt !== undefined) {
        if (!UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
        body.amountBase = amt;
      } else {
        if (all !== '1') return bad('all');
        body.all = true;
      }
      const ch = chainParam();
      if (ch !== 'arbitrum') return bad('ch');
      Object.assign(body, { market: mid, chain: ch });
      break;
    }
    case 'morpho-close': {
      const mid = get('mid');
      if (!mid || !/^0x[0-9a-fA-F]{64}$/.test(mid)) return bad('mid');
      const ch = chainParam();
      if (ch !== 'arbitrum') return bad('ch');
      Object.assign(body, { market: mid, chain: ch });
      break;
    }
    case 'pay-agent': {
      // path stays 'pay-agent' -> POST /api/agents/v2/prepare/pay-agent.
      // The chain (ch) rides along so the page rebuilds on the same chain
      // and switches the wallet to it — same as swap. The token (tk)
      // rides along so the page rebuilds the same token, not the USDG
      // default: a POLYDASH amount in base units (18 decimals) rebuilt
      // as USDG would be a different payment entirely.
      const to = addr('to');
      if (!to) return bad('to');
      const amt = get('amt');
      if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      const n = get('n');
      if (n !== undefined && (n.length === 0 || n.length > 140)) return bad('n');
      const ch = get('ch');
      if (ch !== undefined && ch !== 'hood' && ch !== 'arbitrum') return bad('ch');
      if (ch === 'arbitrum') chain = 'arbitrum';
      const tk = get('tk');
      // The token must be payable on the link's chain (the same table the
      // tool enforces — a BOW amount rebuilt as USDG would be a different
      // payment entirely, and an unlisted token is refused by the API).
      if (tk !== undefined) {
        const chainId = chain === 'arbitrum' ? 42161 : 4663;
        if (!payTokenSymbols(chainId).some((s) => s.toLowerCase() === tk.toLowerCase())) return bad('tk');
      }
      Object.assign(body, { recipient: to, amount: amt }, n !== undefined ? { note: n } : {}, ch !== undefined ? { chain: ch } : {}, tk !== undefined ? { token: tk.toUpperCase() } : {});
      break;
    }
    case 'settle': {
      // path stays 'settle-pay' -> POST /api/agents/v2/prepare/settle-pay.
      // The invoice code carries payee + amount; the API re-checks the
      // checksum, the non-US gate (geo + attestation below), balance,
      // and price at rebuild time. Attestation is asserted by the
      // signer opening this link outside the US — geo still refuses US.
      const inv = get('inv');
      if (!inv || inv.length > 600 || !/^[A-Za-z0-9_.-]+$/.test(inv)) return bad('inv');
      const sym = get('sym');
      if (!sym || !/^[A-Za-z.]{1,10}$/.test(sym)) return bad('sym');
      const mode = get('mode');
      if (mode !== undefined && mode !== 'direct' && mode !== 'usdg' && mode !== 'stablecoin' && mode !== 'usdc') return bad('mode');
      const ch = get('ch');
      if (ch !== undefined && ch !== 'hood' && ch !== 'arbitrum') return bad('ch');
      if (ch === 'arbitrum') chain = 'arbitrum';
      path = 'settle-pay';
      // Symbol case matters on Arbitrum (rNVDA / NVDAx); Hood symbols are
      // plain tickers and uppercase safely.
      Object.assign(body, { invoice: inv, symbol: ch === 'arbitrum' ? sym : sym.toUpperCase(), nonUsPerson: true, confirmLarge: true }, mode !== undefined ? { mode } : {}, ch !== undefined ? { chain: ch } : {});
      break;
    }
    case 'earn-lock': {
      // path is 'agent-earn-create-job' -> POST /api/agents/v2/prepare/agent-earn-create-job.
      // The job id rides along so the page rebuilds the lock for the same
      // screened-in job — the lock is always rebuilt for the connected
      // wallet, so a link minted for one poster cannot lock another's job.
      const job = get('job');
      if (!job || !/^0x[0-9a-fA-F]{64}$/.test(job)) return bad('job');
      path = 'agent-earn-create-job';
      body.jobId = job;
      break;
    }
    case 'earn-claim': {
      // path is 'agent-earn-claim' -> POST /api/agents/v2/prepare/agent-earn-claim.
      // The job id rides along so the page rebuilds the claim for the same
      // job — the tool refuses any wallet but the assignee, so a link minted
      // for one agent cannot be claimed by another.
      const job = get('job');
      if (!job || !/^0x[0-9a-fA-F]{64}$/.test(job)) return bad('job');
      path = 'agent-earn-claim';
      body.jobId = job;
      break;
    }
    case 'stake-stake': {
      // path is 'stake' -> POST /api/agents/v2/prepare/stake. amt is the
      // decimal amount in stake-token units (not base units).
      const pool = addr('pool');
      if (!pool) return bad('pool');
      const amt = get('amt');
      if (!amt || !/^\d+(\.\d+)?$/.test(amt) || Number(amt) <= 0) return bad('amt');
      path = 'stake';
      Object.assign(body, { pool, amount: amt });
      break;
    }
    case 'stake-unstake': {
      // path is 'stake-unstake' -> POST /api/agents/v2/prepare/stake-unstake.
      // Either all=true (rebuilds against the live share balance at sign
      // time) or amt = the exact share count in base units.
      const pool = addr('pool');
      if (!pool) return bad('pool');
      const all = get('all');
      const amt = get('amt');
      if (all !== undefined && all !== 'true') return bad('all');
      if (all === 'true' && amt !== undefined) return bad('all or amt (exactly one)');
      if (all !== 'true') {
        if (!amt || !UINT.test(amt) || BigInt(amt) === 0n) return bad('amt');
      }
      path = 'stake-unstake';
      Object.assign(body, { pool }, all === 'true' ? { all: true } : { shares: amt });
      break;
    }
    case 'stake-claim': {
      // path is 'stake-claim' -> POST /api/agents/v2/prepare/stake-claim.
      const pool = addr('pool');
      if (!pool) return bad('pool');
      path = 'stake-claim';
      body.pool = pool;
      break;
    }
    case 'stake-create-pool': {
      // path is 'stake-create-pool' -> POST /api/agents/v2/prepare/stake-create-pool.
      // Amounts ride as decimals (token units); stt is the exact start time
      // the API used, so the rebuild is byte-identical.
      const st = addr('st');
      if (!st) return bad('st');
      const rt = addr('rt');
      if (!rt) return bad('rt');
      const ramt = get('ramt');
      if (!ramt || !/^\d+(\.\d+)?$/.test(ramt) || Number(ramt) <= 0) return bad('ramt');
      const d = get('d');
      const durationDays = d === undefined ? null : intIn(d, 1, 3650);
      if (durationDays === null) return bad('d');
      const fee = get('fee');
      const claimFeeBps = fee === undefined ? null : intIn(fee, 100, 500);
      if (claimFeeBps === null) return bad('fee');
      const n = get('n');
      if (!n || n.length > 64) return bad('n');
      const stt = get('stt');
      if (!stt || Number.isNaN(new Date(stt).getTime())) return bad('stt');
      const desc = get('desc');
      if (desc !== undefined && desc.length > 280) return bad('desc');
      const cap = get('cap');
      if (cap !== undefined && (!/^\d+(\.\d+)?$/.test(cap) || Number(cap) <= 0)) return bad('cap');
      path = 'stake-create-pool';
      Object.assign(body, {
        stakeToken: st, rewardToken: rt, rewardAmount: ramt,
        durationDays, claimFeeBps, name: n, startTime: stt,
      }, desc !== undefined ? { description: desc } : {}, cap !== undefined ? { maxTotalStake: cap } : {});
      break;
    }
    case 'liquidity-create-pool': {
      const tx = addr('tx'); if (!tx) return bad('tx');
      const ty = addr('ty'); if (!ty) return bad('ty');
      const bs = intIn(get('bs') ?? '', 1, 400); if (bs === null) return bad('bs');
      const ai = intIn(get('ai') ?? '', 1, 16777215); if (ai === null) return bad('ai');
      path = 'liquidity-create-pool';
      Object.assign(body, { tokenX: tx, tokenY: ty, binStep: bs, activeId: ai });
      break;
    }
    case 'liquidity-add': {
      const tx = addr('tx'); if (!tx) return bad('tx');
      const ty = addr('ty'); if (!ty) return bad('ty');
      const bs = intIn(get('bs') ?? '', 1, 400); if (bs === null) return bad('bs');
      const sh = get('sh');
      if (sh !== 'spot' && sh !== 'curve' && sh !== 'bid-ask') return bad('sh');
      const rb = intIn(get('rb') ?? '', 1, 201); if (rb === null || rb % 2 === 0) return bad('rb');
      const ax = get('ax') ?? '0'; const ay = get('ay') ?? '0';
      if (!/^\d+(\.\d+)?$/.test(ax) || !/^\d+(\.\d+)?$/.test(ay)) return bad('ax/ay');
      if (Number(ax) === 0 && Number(ay) === 0) return bad('ax/ay');
      const sl = slip(); if (sl === null) return bad('sl');
      path = 'liquidity-add';
      Object.assign(body, { tokenX: tx, tokenY: ty, binStep: bs, shape: sh, rangeBins: rb, amountX: ax, amountY: ay },
        sl !== undefined ? { slippageBps: sl } : {});
      break;
    }
    case 'liquidity-remove': {
      const pool = addr('pool'); if (!pool) return bad('pool');
      const pct = intIn(get('pct') ?? '100', 1, 100); if (pct === null) return bad('pct');
      path = 'liquidity-remove';
      Object.assign(body, { pool, percent: pct });
      break;
    }
    case 'liquidity-claim-fees': {
      const pool = addr('pool'); if (!pool) return bad('pool');
      path = 'liquidity-claim-fees';
      body.pool = pool;
      break;
    }
  }

  return { ok: true, action, path, body, chain, ref, client, chatCode: h ? h.toLowerCase() : null, preparedFor: f, returnUrl: r, linkAddresses };
}
