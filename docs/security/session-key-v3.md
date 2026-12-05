# PolypadSessionKeyModuleV3: H1 fix (increaseApproval bypass)

Status: **code and tests only. Not deployed, nothing broadcast, nothing signed.**
Every on-chain step below needs Jon's explicit go on the exact transaction, and
the code should go through Polydash Blockchain Security review before that. This is
not an independent third-party review.

## Finding (H1)

`PolypadSessionKeyModuleV2._preCharge` (src/agent-wallet/PolypadSessionKeyModuleV2.sol, ~line 538)
parses only `transfer`, `transferFrom`, `approve`, `increaseAllowance` and
`decreaseAllowance`. Any other selector sent to an allowlisted target passes with
the ETH-value check only. The balance-delta check (H-01 fix) only sees tokens
that leave **during** the call, so an allowance granted in the call and pulled
later is never charged.

USDG (Paxos) exposes `increaseApproval(address,uint256)` (`0xd73dd623`). USDG must be
an allowlisted target for normal USDG payments, so a session key can call
`USDG.increaseApproval(attacker, 1e30)`. Nothing is charged, and the attacker
then pulls the wallet's whole balance with `transferFrom`.

Live exposure, checked read-only on Robinhood Chain on Dec 5, 2026 (block ~130.84M):

| Wallet (V2 module 0xB8A9…b270) | Agent key | USDG allowlisted | USDG balance | Daily cap |
|---|---|---|---|---|
| 0x655E6F7B3392e20F77FFFA40Db2D755F0294065F | 0xC142…9cF2 | **yes** (also POLYDASH 0x3195…68e4 and escrow 0x4fce…918b) | 9.75 USDG | 100 USDG |
| 0xE36AF524B15AD3e6F321EC76B1f7cBd52e7c5FB1 | 0x7B90…577c | no (target: 0x9a21… only) | 0 | 1 USDG |

Both wallets are owned by 0x9a21c75aC263cC43125E70200636f6397f8776d0 (threshold 1).
The PoC is `polydash-security/poc/test/SessionKeyBypass.t.sol`, ported here as
`test/agent-wallet/fork/SessionKeyV3Bypass.fork.t.sol`.

## Fix (V3, new file; V2 untouched)

`src/agent-wallet/PolypadSessionKeyModuleV3.sol` is V2 plus three checks in `_execute`:

1. **Global deny-list, for any target** (`isForbiddenSelector`). The table lists the 26 blocked selectors.
2. **Strict mode for capped tokens.** If the target is a token this key has a cap
   entry for, only `transfer`, `transferFrom`, `approve`, `increaseAllowance` and
   `decreaseAllowance` are accepted (`isAllowedTokenSelector`). Empty or short
   calldata reverts too.
3. **Post-call allowance check, fail-closed.** On the parsed approve,
   increaseAllowance and decreaseAllowance paths, the spender's allowance after
   the call must not exceed what the module charged for:
   - approve: at most `amount`
   - increaseAllowance: at most before + added
   - decreaseAllowance: at most before
   If `allowance()` can't be read, the call reverts.

| Selector | Function | Why |
|---|---|---|
| 0xd73dd623 | increaseApproval(address,uint256) | H1 (Paxos / USDG) |
| 0x66188463 | decreaseApproval(address,uint256) | non-standard; use approve(spender,0) |
| 0x426a8493 | approve(address,uint256,uint256) | CAS approve / ERC-6909 |
| 0xd505accf | permit (EIP-2612) | signature approval |
| 0x8fcbaf0c | permit (DAI) | signature approval |
| 0x9fd5a6cf | permit(…,bytes) | EIP-1271 style permit |
| 0x87517c45 | Permit2 approve | allowance outside module |
| 0x2b67b570 / 0x2a2d80d1 | Permit2 permit single / batch | allowance outside module |
| 0xa22cb465 | setApprovalForAll | operator grant |
| 0x558a7297 | setOperator (ERC-6909) | operator grant |
| 0x959b8c3f | authorizeOperator (ERC-777) | operator grant |
| 0xc04a8a10 | approveDelegation | credit delegation |
| 0x3177029f / 0xcae9ca51 | approveAndCall (ERC-1363) | approval + call |
| 0xac9650d8 / 0x5ae401dc / 0x1f0464d1 | multicall variants | a token's own multicall delegatecalls itself, so msg.sender stays the Safe |
| 0x252dba42 / 0x82ad56cb / 0x174dea71 / 0xbce38bd7 / 0x399542e9 / 0xc3077fa9 | Multicall3 family | batch wrapper |
| 0xd2423b51 | batch(bytes[],bool) | BoringBatchable |
| 0x8d80ff0a | multiSend(bytes) | Safe MultiSend |

The interface is unchanged from V2: same function names, argument types,
selectors, events and storage getters. The unchanged `PolypadWalletFactoryV2`
and `PolypadAgent4337Module` sources work against a V3 address with only their
constructor argument changed; the V3 tests use them that way. New in V3:
`SelectorForbidden(bytes4)`, `AllowanceCheckFailed()`, `isForbiddenSelector`
and `isAllowedTokenSelector`.

Behaviour change: the agent key can no longer call multicall-style routers. The
current app session-key flows (pay-agent and fund-invest) only use `transfer`,
so they are not affected.

## Tests

- `test/agent-wallet/PolypadSessionKeyModuleV3.t.sol`: 17 tests.
  - The H1 PoC passes on V2 (the bypass works and drains far more than the cap) and reverts on V3.
  - Every deny-listed selector reverts on both a capped token and a non-token target.
  - Also covered: permit, multicall-wrapped increaseApproval, strict mode, the
    parsed paths (unchanged), the post-call check against a lying token, and 2
    fuzz tests at 1,000 runs (any selector, any amount, then the attacker drains
    whatever allowance exists: outflow ≤ charged ≤ cap).
- `test/agent-wallet/PolypadSessionKeyModuleV3.invariants.t.sol`: 3 invariants
  (128 runs × 64 depth, 8,192 calls, 0 reverts): outflow never exceeds charged,
  daily spend stays within the cap, and the attacker never gets an allowance or
  funds. As a check that the invariants catch the bug, the same handler pointed
  at V2 fails 2 of the 3 (the attacker drains 1,000,000 USDG).
- `test/agent-wallet/fork/SessionKeyV3Bypass.fork.t.sol` runs against live
  Robinhood Chain state (read-only fork). It reproduces H1 on the deployed V2,
  then deploys V3 in the fork, migrates the same wallet and shows the call
  reverts. It is skipped unless `FORK_RPC` is set.

## Migration (needs Jon's go per transaction)

V2 can't be patched in place. The 4337 module's `SESSION_KEY_MODULE` is
immutable (0x49F4…c8E5 points at V2), so it is redeployed with the same source.

**A. Deployer txs (0x9a21…d0)**
1. Deploy `PolypadSessionKeyModuleV3` (no constructor args).
2. Deploy `PolypadAgent4337Module(0x0000000071727De22E5E9d8BAf0edAc6f37da032, <V3>)`.
3. For new wallets only:
   - Deploy `PolypadWalletFactoryV2` (same source) with `<V3>` and `<new 4337>`.
   - Either deploy a new `PolypadPaymaster`, or call `setFactory` on 0x03db…86EA.
     `setFactory` would stop sponsorship for wallets made by the old factory,
     because the paymaster checks `factory.isPolypadWallet`. A second paymaster
     keeps both.

If the deployer nonce is still 278 when A1 and A2 go out, the addresses will be
V3 = 0x3a40A654DB639EF3b6BB09Af44CB16A2f6779Fb7 and
4337 = 0xa21E5F112cb4f53507b1242C56166bD8f6AB6464.

**B. Per existing wallet: one owner Safe tx**

- to = MultiSendCallOnly v1.4.1 0x9641d764fc13c8B624c04430C7356C1C7C8102e2
- operation = DelegateCall
- The batch:
  1. `enableModule(V3)`
  2. `V3.setKeyPolicy` with the same expiry and window
  3. `V3.setTokenCaps` for each capped token
  4. `V3.setAllowedTarget` for each target
  5. `V3.setBackupKey`
  6. `enableModule(new4337)`
  7. `setFallbackHandler(new4337)`
  8. `disableModule(V3, old4337)`
  9. `disableModule(V3, V2)`

The exact calldata for both live wallets is in
`docs/security/session-key-v3-migration-calldata.txt`; regenerate it with
`script/agent-wallet/session-key-v3-migration-calldata.sh` if the addresses
change. Both batches were run on a Robinhood Chain fork (deployer pranked at
nonce 278, owner pre-approved signature). Afterwards:
- the module list is exactly [new4337, V3]
- the fallback handler is new4337
- the policy and caps match the live values
- an agent USDG transfer works (on 0x655E)
- increaseApproval reverts and the attacker allowance stays 0

**C. App (production code, not in this PR).**
`polypad/web/lib/agents-api/v2/pay-agent.ts`, `fund-invest.ts` and
`lib/agent-wallet/client.ts` hard-code `0xB8A9…b270`. After migration they must
read the module per wallet (or point at V3), or cap reads will be wrong.

Notes:
- Spent counters don't carry over. Migrating mid-day lets the key spend up to
  another full daily cap that UTC day. Migrate just after 00:00 UTC, or freeze
  on V2 first.
- Interim options on V2 before migration (owner txs):
  - `V2.setAllowedTarget(0x655E…, USDG, false)` closes H1 for USDG, but blocks
    the key's USDG payments and escrow approvals.
  - `V2.setFrozen(0x655E…, true)`.
  - Keep the wallet's USDG balance low. It is 9.75 USDG today.

## Open risks / follow-ups

- **Uncapped-token targets.** Strict mode applies only to tokens the key has a
  cap for. An allowlisted token without a cap could still have an unknown
  custom allowance selector that isn't on the deny-list. Owners should not
  allowlist token contracts they haven't capped. An option for a later version
  is a per-target selector allowlist.
- **Owner-controlled contracts.** An allowlisted contract the Safe owns (for
  example `transferOwnership`) is out of scope for a spend cap.
- **V1 module 0xEf35…B20e** (wallets 0x087c…bdd5 and 0x673c…7222) has the same
  unparsed-selector gap and no balance-delta accounting. Its allowlist includes
  PDGFUND 0x7c1d…85ef; USDG is not allowlisted there. Security should assess it.
- The deny-list is a list. New allowance standards need a new module version.
  Strict mode is the default-deny backstop for capped tokens.
- Batch wrappers are blocked for the agent key (see the behaviour change above).
