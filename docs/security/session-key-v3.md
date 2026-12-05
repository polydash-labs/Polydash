# PolypadSessionKeyModuleV3: H1 fix (increaseApproval bypass) and review round 1

Status: **code, tests and tooling only. Not deployed, nothing broadcast, nothing signed.**
Every on-chain step below needs Jon's explicit go on the exact transaction. The
code has had an internal review by Polydash Blockchain Security (round 1,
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
5. **Post-call allowance check, fail-closed.** On approve, increaseAllowance and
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

**Residual risk:** with an owner-funded deposit, a key can burn that deposit
through a high gas price. The loss is bounded by the deposit size the owner chose.

## 3. Migration procedure (review B1: deploy, then generate from real addresses)

No address is predicted or hard-coded. Calldata is generated only from the real
deployed addresses, after the pre-sign checks pass.

**Step A (deployer txs, need Jon's go on each).** Run
`script/agent-wallet/DeploySessionKeyV3.s.sol` from the PR commit. It makes two
contract creations:
1. `PolypadSessionKeyModuleV3()`, no constructor args.
2. `PolypadAgent4337ModuleV3(0x0000000071727De22E5E9d8BAf0edAc6f37da032, <V3 from step 1>)`.

A dry run without `--broadcast` shows the exact transactions. The deployer's
nonce no longer matters.

**Step B (pre-sign check + calldata, read-only).** Run
`python3 script/agent-wallet/session_key_v3_migration.py --rpc <Robinhood Chain RPC> --v3 <real> --new4337 <real> --wallet 0x655E… --wallet 0xE36A… --wallet 0x7610… --out migration.json`.

It refuses to print calldata (exits non-zero) unless all of these pass:
- chain id is 4663
- V3's on-chain runtime code hash equals `keccak256(type(PolypadSessionKeyModuleV3).runtimeCode)`
  from the deploy script's own compilation unit (the bytecode step A deploys)
- the new 4337 module's runtime code matches the build, with immutables masked
- `new4337.SESSION_KEY_MODULE() == V3` and `SUPPORTED_ENTRYPOINT() == 0x0000000071727De22E5E9d8BAf0edAc6f37da032`
- MultiSendCallOnly has code
- per wallet:
  - modules are exactly [old4337, V2] and the fallback is old4337
  - single owner with threshold 1
  - the V2 policy exists and there is no pending V2 rotation
  - **V2 `getSpent == 0` for every capped token**
  - no allowlisted target is a module, V3, the new 4337 module or the wallet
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
- Sign just after 00:00 UTC (4:00 PM PST), or re-run step B right before signing.
  V2 spend doesn't carry over (review question c and N6).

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
- `test/agent-wallet/security-review/`: Security's suite. Closed gaps were
  converted to `*_FIXED`; open gaps keep `*_GAP`.
- `test/agent-wallet/fork/SessionKeyV3Bypass.fork.t.sol` and the fork suites run only when `FORK_RPC` is set.
