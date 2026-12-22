# PolypadSessionKeyModuleV3: H1 fix (increaseApproval bypass), review rounds 1 and 2

Status: **code, tests and tooling only. Not deployed, nothing broadcast, nothing signed.**
Every on-chain step below needs Jon's explicit go on the exact transaction. The
code has had internal reviews by Polydash Blockchain Security (rounds 1 and 2,
Dec 5, 2026); it has not had an independent third-party review.

## 1. Finding (H1)

`PolypadSessionKeyModuleV2._preCharge` (~L538) parses only `transfer`, `transferFrom`,
`approve`, `increaseAllowance` and `decreaseAllowance`. Any other selector sent to an
allowlisted target passes with the ETH-value check only. USDG (Paxos) has
`increaseApproval(address,uint256)` (`0xd73dd623`), and USDG must be an allowlisted
target for normal payments. A session key can therefore grant an attacker an
unlimited allowance at zero charge; the attacker pulls the balance later, outside
the module. The PoC is ported in `test/agent-wallet/fork/SessionKeyV3Bypass.fork.t.sol`.

Live V2 wallets (module 0xB8A9…b270), read-only check on Dec 5, 2026:

| Wallet | Agent key | USDG allowlisted | Holdings | Daily caps |
|---|---|---|---|---|
| 0x655E6F7B3392e20F77FFFA40Db2D755F0294065F | 0xC142…9cF2 | **yes** (also POLYDASH, escrow 0x4fce…918b) | 9.75 USDG | 100 USDG, 1M POLYDASH |
| 0xE36AF524B15AD3e6F321EC76B1f7cBd52e7c5FB1 | 0x7B90…577c | no (target 0x9a21… only) | 0.00005 ETH | 1 USDG, 0.00005 ETH |
| 0x76106BFBE487402A381Ca8b7411EF7262D7DE70f (Safe 1.3.0) | 0x29A0…f3f3 | no (targets 0xdb55…9486, 0x514e…25eF, 0x1f7e…C92b) | 0.01 ETH | 5,000 USDG |

All three are owned by 0x9a21c75aC263cC43125E70200636f6397f8776d0 (threshold 1),
with modules [old 4337 0x49F4…c8E5, V2] and the old 4337 module as fallback handler.

## 2. Contracts in this PR

### PolypadSessionKeyModuleV3 (new file; V2 untouched)

Checks in `_execute`, in order:
1. **Global deny-list, for any target** (`isForbiddenSelector`, 41 selectors):
   - allowance setters: increaseApproval, decreaseApproval, CAS/ERC-6909 approve
   - signature approvals: EIP-2612, DAI and bytes-style permit
   - Permit2: approve, permit (single and batch), transferFrom (single and batch), permitTransferFrom
   - operator and delegation grants: setApprovalForAll, setOperator, authorizeOperator, approveDelegation, approveAndCall (both forms)
   - batch wrappers: multicall (3 forms), the Multicall3 family, batch, multiSend
   - unmetered token movements: ERC-721/1155 safeTransferFrom and safeBatchTransferFrom, ERC-6909 transfer and transferFrom, ERC-777 send and operatorSend, ERC-1363 transferAndCall and transferFromAndCall
2. **Strict mode on capped tokens.** Only transfer, transferFrom, approve,
   increaseAllowance and decreaseAllowance are accepted. Empty or short calldata reverts.
3. **Non-zero cap for the parsed value-moving selectors** (review N2, partial).
   transfer, transferFrom, approve and increaseAllowance revert on a target whose
   cap is 0, even when the amount is 0. This closes the ERC-721 tokenId-0 path.
   decreaseAllowance stays open so the key can revoke spenders.
4. **No module targets** (review N4). `setAllowedTarget(…, true)` reverts if the
   target is an enabled Safe module, and `_execute` re-checks
   `isModuleEnabled(to)` at call time. Removing a target is always allowed.
5. **No EntryPoint target** (review round 2). `setAllowedTarget` (true or false) and `_execute` revert
   `TargetForbidden()` for the ERC-4337 v0.7 EntryPoint
   0x0000000071727De22E5E9d8BAf0edAc6f37da032. If it were allowlisted, the key could
   call `withdrawTo(attacker, amount)` on the Safe's gas deposit with no cap or charge.
   The pre-sign script checks this on the deployed V3 (an `eth_call` that must revert with
   `TargetForbidden()`) and refuses a wallet whose targets include the EntryPoint.
6. **Post-call allowance check, fail-closed.** On approve, increaseAllowance and
   decreaseAllowance, the spender's allowance after the call can't exceed what the
   module charged for.

The interface is unchanged from V2: same functions, selectors, events and getters.
New in V3: the errors `SelectorForbidden(bytes4)` and `AllowanceCheckFailed()`,
and the views `isForbiddenSelector` and `isAllowedTokenSelector`.

### PolypadAgent4337ModuleV3 (new file; the deployed 4337 source is untouched)

This is the deployed PolypadAgent4337Module plus one change for **N1**. An
agent-key UserOp with `missingAccountFunds > 0` reverts `validateUserOp` with
`AgentOpMustNotPrefund()`, so the Safe never pays gas for an agent op at a gas
price the key picks. Agent ops need either:
- a paymaster, such as the Polypad paymaster with its own per-wallet and global daily caps, or
- an EntryPoint deposit the owner made for the Safe (`EntryPoint.depositTo(safe)`), which is an explicit gas budget the owner sizes.

The owner path is unchanged.

**Fee and prefund ceilings (review round 2, item 3).** For agent-key ops the module also
enforces, whoever pays (paymaster or owner deposit):

| Constant | Value | Error |
|---|---|---|
| `MAX_AGENT_OP_MAX_FEE_PER_GAS` | 1 gwei (about 50x the 0.02 gwei Robinhood Chain price seen Dec 5, 2026) | `AgentOpFeeTooHigh(uint256)` |
| `MAX_AGENT_OP_PREFUND` | 0.0005 ETH, computed like EntryPoint v0.7: (verification + call + paymaster verification + paymaster postOp + preVerification gas) x maxFeePerGas | `AgentOpPrefundTooHigh(uint256)` |

The fee is checked first, so the prefund product can't overflow. The ceilings are
constants: raising them means a new module and a new owner migration tx, which is
deliberate. Owner ops are not limited. Margin today: a 2.63M-gas op at 0.02 gwei costs
about 0.00005 ETH, 10x under the prefund ceiling. With the ceilings, the worst op an
owner-funded deposit can lose is 0.0005 ETH (0.0029 ETH before, in Security's r2 test at
4 gwei, which is now refused).

**Why this option and not "require the Polypad paymaster":**
- It breaks nothing that runs today. No V2 wallet has ever sent a 4337 op
  (EntryPoint nonce 0 for all three), the paymaster 0x03db…86EA is inactive with a
  0 deposit, and agents use the direct `execute` path, which pays its own gas from
  the key.
- It keeps working when the paymaster is activated, and it allows an owner-funded
  deposit as a fallback.
- It doesn't hard-code a paymaster address into an immutable. The paymaster was
  already replaced once (Nov 22). Pinning it would force another 4337 redeploy
  and migration next time.

**Residual risk:** with an owner-funded deposit, a key can still burn the deposit at up to
1 gwei and 0.0005 ETH per op, so the loss is bounded per op and by the deposit the owner
chose. Don't pre-deposit for agent wallets unless needed, and keep any deposit small.

## 3. Migration procedure (review B1: deploy, then generate from real addresses)

No address is predicted or hard-coded. Calldata is generated only from the real
deployed addresses, after the pre-sign checks pass.

**Step A (deployer txs, need Jon's go on each).** Run
`script/agent-wallet/DeploySessionKeyV3.s.sol` from the PR commit. It makes two
contract creations:
1. `PolypadSessionKeyModuleV3()`, no constructor args.
2. `PolypadAgent4337ModuleV3(0x0000000071727De22E5E9d8BAf0edAc6f37da032, <V3 from step 1>)`.

A dry run without `--broadcast` shows the exact transactions. The deployer's
nonce no longer matters. Deploy ONLY with this script: it compiles V3 together
with the 4337 module (no-IR), and the pinned hash below is that build. `forge create`
of V3 would use the standalone IR artifact and the pre-sign check would refuse it.

**Step B (pre-sign check + calldata, read-only).** Run
`python3 script/agent-wallet/session_key_v3_migration.py --rpc <Robinhood Chain RPC> --v3 <real> --new4337 <real> --wallet 0x655E… --wallet 0xE36A… --wallet 0x7610… --reviewed-commit <the PR head sha Security reviewed> --max-utc-seconds-into-day 900 --out migration.json`.

It refuses to print calldata (exits non-zero) unless all of these pass:
- chain id is 4663
- V3's on-chain runtime code hash equals the **hard-coded** `PINNED_V3_RUNTIME_HASH` (section 3a)
- the new 4337 module's on-chain code, with its 10 immutable words zeroed (each checked to hold the
  EntryPoint or V3 address first), hashes to the **hard-coded** `PINNED_4337V3_MASKED_HASH`
- `new4337.SESSION_KEY_MODULE() == V3` and `SUPPORTED_ENTRYPOINT() == 0x0000000071727De22E5E9d8BAf0edAc6f37da032`
- the EntryPoint has code, and `V3.setAllowedTarget(wallet, EntryPoint, true)` reverts with `TargetForbidden()`
- MultiSendCallOnly has code
- optional `--reviewed-commit <sha>`: git HEAD equals that sha, the work tree is clean (the untracked `broadcast/`
  folder that step A writes is ignored), and a local rebuild
  reproduces the pinned V3 hash (`--verify-local-build` does only the rebuild check)
- optional `--max-utc-seconds-into-day N`: the chain head is at most N seconds after 00:00 UTC
- per wallet:
  - modules are exactly [old4337, V2] and the fallback is old4337
  - single owner with threshold 1
  - the V2 policy exists and there is no pending V2 rotation
  - **V2 `getSpent == 0` for every capped token**
  - no allowlisted target is a module, V3, the new 4337 module, the EntryPoint or the wallet
  - an `eth_call` of the owner's `execTransaction` returns true

The output gives, per wallet: the Safe tx fields, the data, the nonce and the
`safeTxHash` to compare in the signer.

**Step C (one owner Safe tx per wallet, needs Jon's go on each).**
- to = MultiSendCallOnly v1.4.1 0x9641d764fc13c8B624c04430C7356C1C7C8102e2
- value 0, operation 1 (DelegateCall), safeTxGas 0, so the batch is atomic
- The batch:
  1. `enableModule(V3)`
  2. `V3.setKeyPolicy` (same expiry and window)
  3. `V3.setTokenCaps` for each V2 policy token
  4. `V3.setAllowedTarget` for each current V2 target (taken from AllowedTargetSet logs, filtered by `allowedTargets == true`)
  5. `V3.setBackupKey`, plus `setFrozen` if the wallet was frozen
  6. `enableModule(new4337)`
  7. `setFallbackHandler(new4337)`
  8. `disableModule(V3, old4337)`
  9. `disableModule(V3, V2)`
- The sizes are 12 calls (0x655E), 10 (0xE36A) and 11 (0x7610).
- V2 spend doesn't carry over (review question c and N6), so a wallet whose key spent on V2 today can
  move up to a second cap on V3 the same UTC day. See 3b for how the check-to-execution window is handled.

**3a. Pinned bytecode (review round 2, P1).** The script no longer trusts the signer's working tree or
compiler. Both expected hashes are constants in the script, and `foundry.toml` pins solc `=0.8.38` for
`PolypadSessionKeyModuleV3.sol`, `PolypadAgent4337ModuleV3.sol` and `DeploySessionKeyV3.s.sol` (other files keep
following their own pragma; several use older exact pragmas). Built with solc 0.8.38, optimizer 200
runs, evm cancun, no-IR, `bytecode_hash = "None"` (repinned Dec 21, 2026 — with ipfs metadata the
runtime hash depended on each build context's source set, so test/deploy/rebuild never agreed;
the code body is byte-for-byte the reviewed build, only the 41-byte metadata trailer is gone):

| Item | Value |
|---|---|
| V3 runtime code hash (`PINNED_V3_RUNTIME_HASH`) | `0x8c92e972478b719a1abbc217698d430e07be9c907e8edb25b0bd3fe7a2883af1` |
| 4337V3 runtime code hash, 10 immutable words zeroed (`PINNED_4337V3_MASKED_HASH`) | `0x6c83892caa9e24e2a643f2bf13ba8a776d1f2b467889770e2d3b847c0eb8ffdb` |
| 4337V3 runtime code length | 8,824 bytes |
| Immutable word offsets, EntryPoint (6) | 413, 1166, 1498, 2249, 2492, 4043 |
| Immutable word offsets, V3 address (4) | 680, 4326, 4601, 4794 |

These replace the b5a7bd7 values (V3 0xaca3d8e3…, 4337V3 0x7e5bf476…), because round 2 changes both contracts.
With no metadata hash, comment-only edits no longer change the hashes; any code edit does. If a
contract changes after review, recompute and re-review:
`forge script script/agent-wallet/DeploySessionKeyV3.s.sol --sig "expectedV3RuntimeHash()"` for V3, and for 4337V3
zero the `immutableReferences` words of `out/PolypadAgent4337ModuleV3.sol/PolypadAgent4337ModuleV3.json`
`deployedBytecode` and `cast keccak` it. Both were cross-checked against code actually deployed on a local fork.
The commit can't contain its own sha, so the commit pin is the `--reviewed-commit` flag; the hash comparison
is the gate in both modes. Fault injection (local fork only; output in `docs/security/session-key-v3-r2-faultlog.txt`): a V3 with the increaseApproval deny removed, a 4337V3 without the no-prefund rule, a 4337V3 with the wrong
EntryPoint, a 4337V3 wired to V2, swapped addresses and a dirty tree are all refused, including when the script
runs from the tampered tree.

**3b. TOCTOU: V2 spend between the check and execution (review round 2, item 4). My call: no guard contract;
documented procedure plus two script options.**
- A guard that reverts when V2 `getSpent > 0` inside the batch would need a new contract. No existing view can
  do it: MultiSendCallOnly only ignores or propagates reverts, and no V2 function reverts on spent > 0. A new
  contract means a third deployment and its own review, to cover a window of minutes.
- Exposure if it happens: the key spends on V2 after the check, then V3 allows a second cap the same UTC day. It is
  bounded by the wallet balance and 2x the daily cap. Today that is 9.75 USDG on 0x655E and about 0 elsewhere
  (0x7610 holds 0.01 ETH and no USDG).
- Procedure (default): run step B and execute step C right after 00:00 UTC. Use `--max-utc-seconds-into-day 900` so
  the script refuses to produce calldata later than 15 minutes after midnight UTC (4:00 PM PST). Re-run step B
  right before signing; it re-checks `getSpent == 0` and gives a new safeTxHash if anything moved.
- Procedure (stronger, 3 extra owner txs): freeze V2 first, then re-check. For each wallet the owner (0x9a21…)
  executes a Safe tx with to = V2 0xB8A927dfd18D87f5a041706b14424CBBA59Db270, value 0, operation 0,
  data = `V2.setFrozen(wallet, true)`:
  - 0x655E…: `0xac869cd8000000000000000000000000655e6f7b3392e20f77fffa40db2d755f0294065f0000000000000000000000000000000000000000000000000000000000000001`
  - 0xE36A…: `0xac869cd8000000000000000000000000e36af524b15ad3e6f321ec76b1f7cbd52e7c5fb10000000000000000000000000000000000000000000000000000000000000001`
  - 0x7610…: `0xac869cd800000000000000000000000076106bfbe487402a381ca8b7411ef7262d7de70f0000000000000000000000000000000000000000000000000000000000000001`

  Then run step B with `--v2-frozen-for-migration`. It requires V2 frozen on every wallet, still requires `getSpent == 0`,
  and does NOT copy the frozen flag to V3 (otherwise the migrated wallet would start frozen). While V2 is frozen the key
  can't spend on V2 (`WalletFrozen`), so nothing can change between the check and step C. Freezing blocks the agent's
  payments on that wallet until step C lands; the owner can unfreeze with `V2.setFrozen(wallet, false)`.
  Checked on a local fork: frozen V2 rejects the key, the batch from this mode leaves V3 unfrozen and the key's V3
  transfer works.

**Step D (app, ships with the migration; N7).**
`polypad/web/lib/agents-api/v2/pay-agent.ts`, `fund-invest.ts` and
`lib/agent-wallet/client.ts` hard-code V2 0xB8A9…b270. Switch them to read the
module per wallet, or to V3, in the same release.

**Optional, for new wallets.** Deploy a new `PolypadWalletFactoryV2` pointed at V3
and the new 4337 module, plus a new paymaster or `setFactory` on 0x03db…86EA.
`setFactory` would stop sponsorship for the old factory's wallets.

**Evidence:**
- `test/agent-wallet/security-review/SkV3MigrationFork.t.sol` runs all three
  wallets on a Robinhood Chain fork, using the same build logic as the script.
  - Policy, caps, targets, backup key and frozen state match V2.
  - Modules end up exactly [new4337, V3] and the fallback is new4337.
  - H1 reverts directly and through the EntryPoint.
  - It includes a deployer nonce shift (wiring is still correct) and a check
    that the pre-sign checks reject swapped, empty, mismatched or V2-spent-today
    wiring.
- The script itself was run end to end on a local anvil fork:
  - with the deployer nonce shifted (V3 landed at 0xa21E…, the address the old
    plan expected for the 4337 module), all checks passed and all three batches
    executed with the expected final state;
  - swapped addresses, a stale or empty V3, and a V2 spend today were each refused.

## 4. Interim options before migration (owner txs on V2)

- `V2.setFrozen(0x655E…, true)`.
- `V2.setAllowedTarget(0x655E…, USDG, false)`. This also blocks the key's USDG
  payments and escrow approvals.
- Keep 0x655E's balance low. It is 9.75 USDG today.

## 5. Remaining items

**N2: per-target selector allowlist, deferred to V3.1. My call and why:**
- V3 now closes the concrete paths Security found, except vault redeem/withdraw:
  - NFT safeTransferFrom
  - tokenId 0 through the parsed selectors
  - Permit2 / ERC-6909 / ERC-777 / ERC-1363 movements
- The remaining gap is an allowlisted, uncapped contract that holds a Safe
  position, for example an ERC-4626 vault's `redeem(shares, attacker, safe)`. It
  is still shown by `test_uncappedVault_redeemToAttacker_GAP`.
- A full per-target selector allowlist would either:
  - be opt-in, which protects no existing wallet unless configured; or
  - be default-deny, which breaks every current non-token target. The escrow
    0x4fce… and the registry/score targets would need per-selector setup that
    the factory and UI can't express today.
- It also adds a new owner-authority surface that needs its own review. It
  belongs in V3.1 together with factory and UI support.
- Not live today: 0x655E's only uncapped contract target, EscrowV2 0x4fce…, holds
  0 USDG and 0 POLYDASH (Security's check).

**Guard until V3.1 (factory and UI, plus the owner wizard copy).** Refuse to
allowlist, as an agent target:
- ERC-4626/vault contracts
- NFT (ERC-721/1155) contracts
- Permit2 (0x000000000022D473030F116dDEE9F6B43aC78BA3)
- ERC-6909 contracts
- any contract where the Safe holds a position or balance, unless that token is capped

Show a warning when a target has code and no cap.

**Paymaster limits to add before activating the paymaster (review round 2, item 5; docs only, no code here).**
The paymaster 0x03db…86EA is inactive with a 0 deposit today. Before `setActive(true)`:
1. Cap `maxFeePerGas` in the paymaster itself. The agent module's 1 gwei / 0.0005 ETH ceilings only cover agent-key
   ops on the V3 4337 module; the paymaster also sponsors owner ops, which have no ceiling.
2. Sponsor only wallets that were registered or created by the factory, not any `createWalletCustom` wallet. Today
   anyone can create wallets for themselves, they count as `isPolypadWallet`, and Security showed 17 self-made
   wallets using 0.00198 of the 0.002 ETH global daily cap and blocking a real user's op
   (`test_r2_paymaster_globalCapExhaustedBySelfMadeWallets`, kept as a documented gap).
3. Size `perWalletDailyCap` and `globalDailyCap` against the 0.0005 ETH op ceiling (one op reserves its full prefund).
4. Keep the paymaster deposit small, and don't pre-deposit EntryPoint funds for agent wallets.

**Vault-redeem UI guard (review round 2, item 5).** An allowlisted, uncapped ERC-4626 vault lets the key call
`redeem(shares, attacker, safe)` or `withdraw(assets, attacker, safe)`; V3 has no recipient check
(`test_uncappedVault_redeemToAttacker_GAP`). Until V3.1: the factory and UI must not allowlist vault contracts
(ERC-4626, or any contract where the Safe holds shares or a position) as agent targets, and the wizard should show a
warning for a target with code and no cap. This is a UI/factory rule, not enforced on-chain.

**N6 (Info): calendar-day caps.** Spend resets at 00:00 UTC, so up to 2× the cap
can move in about 1 second around midnight (`test_dayRollover_twoCapsInOneSecond`).
This is by design (decision 5). A rolling 24-hour window would be a V3.1 change.
Size caps with 2× in mind.

**N7 (Info):** the app hard-codes V2. See step D.

**V1 module 0xEf35250C21308e7d8D57FF1c5a7A5cA5802fB20e.** It has the same gap and
no delta accounting (`SkV1GapFork`). All five wallets have V1 as their only
module, threshold 1, and hold 0 USDG, 0 PDGFUND and 0 ETH. Recommended: each
owner disables V1. One Safe tx per wallet:

- to = the wallet itself, value 0, operation 0 (Call), safeTxGas/baseGas/gasPrice 0, gasToken and refundReceiver 0x0
- data = `disableModule(0x0000000000000000000000000000000000000001, 0xEf35250C21308e7d8D57FF1c5a7A5cA5802fB20e)`
- calldata = `0xe009cfde0000000000000000000000000000000000000000000000000000000000000001000000000000000000000000ef35250c21308e7d8d57ff1c5a7a5ca5802fb20e`

| Wallet | Owner (signer) | Nonce (Dec 5) | safeTxHash at that nonce |
|---|---|---|---|
| 0xcE7fE4DC700F7f4928f8687a9BBe30a6A53d6a52 | 0x9a21…d0 (Jon) | 8 | 0x5042d68720189e175a95887b4a9f451a36798e29dccbba7d8c449bd9f629cc49 |
| 0x23C8DaB658e964832AB8869F72EC218D988f7A7E | 0x9a21…d0 (Jon) | 8 | 0x4f4862d2018efe7a1af593c55ac808d7b67a1a7d89bc3087a164dadf459e4279 |
| 0x36Ae6251c9F45fD71ea67B7E7cD01a10f522Fd7f | 0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da | 8 | 0xa99f3020fb0569849eb4679f2fe0c888a273f22724353d6cf90c82b6c2a6dffd |
| 0x673C6760C881486610EB77D8CB1577F04cD17222 | 0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da | 10 | 0x87fb025438cc7125481cf3b8a65d2aa781454e2fdfd6f5733e566cf1685ab39a |
| 0x087c7c01229edf323A2b40dde472a8A2a6F0BDD5 | 0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da | 10 | 0x94a1f5d1e959dbd00913f0f0354fb983233b30b8b94f55db6e4d9ecdeb9d51a9 |

Re-read the nonce before signing; the hash changes if the nonce moves.
`SkV1DisableFork` runs all five on a fork and confirms the V1 path is dead
afterwards. Don't fund these wallets until V1 is disabled.

**Other open points:**
- The deny-list is a list. New standards need a new version; strict mode is the
  default-deny backstop for capped tokens.
- The agent key can't call multicall-style routers. Current app flows only use
  `transfer`.

## 6. Tests

- `test/agent-wallet/PolypadSessionKeyModuleV3.t.sol`
- `test/agent-wallet/PolypadSessionKeyModuleV3.invariants.t.sol`. The N5 spec is:
  attacker allowance == 0, attacker gains ≤ charged, outflow ≤ charged, and daily
  spend ≤ cap. It passes on seeds 1/2/3 and on the default, ci and fork profiles.
- `test/agent-wallet/security-review/`: Security's round 1 suite. Closed gaps were
  converted to `*_FIXED`; open gaps keep `*_GAP`. `SkV3GasDrain` also covers the fee and prefund
  ceilings (boundaries, paymaster gas counted, owner ops unlimited, the residual burn now bounded).
- `test/agent-wallet/security-review-r2/R2GasAndTargets.t.sol`: Security's round 2 suite. The
  `RESIDUAL` owner-deposit burn test is now `_nowBounded`; `test_r2_entryPoint_forbiddenTarget` is new.
- `test/agent-wallet/PolypadSessionKeyModuleV3.t.sol`: `test_entryPoint_cannotBeAllowlisted` and
  `test_entryPoint_executeBlocked_depositSafe`.
- `test/agent-wallet/fork/SessionKeyV3Bypass.fork.t.sol` and the fork suites run only when `FORK_RPC` is set.
