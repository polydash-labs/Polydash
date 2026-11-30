# Polypad Agent Wallets — Phase 1 (contracts)

Safe-based smart account per AI agent: a session-key module + a thin
factory helper. Standalone commercial product, NOT part of Tokenized Funds.
Additive only — no existing contract is modified, redeployed, or migrated.
Contracts are unaudited (Slither only); no production launch until the
scoped-audit question resolves (spec §8.4).

Spec: `~/workspace/goals/ai-agent-defi-economy-infrastructure/files/agent-wallet-spec.md`

## Contracts

| Contract | File | Role |
|---|---|---|
| `PolypadSessionKeyModule` | `src/agent-wallet/PolypadSessionKeyModule.sol` | Safe module: agent key executes only inside on-chain policy |
| `PolypadWalletFactory` | `src/agent-wallet/PolypadWalletFactory.sol` | One-call wallet creation; transient owner, removes itself |

Live dependencies (Robinhood Chain, 4663 — verified Nov 20, 2026):

| Contract | Address |
|---|---|
| SafeProxyFactory v1.4.1 | `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67` |
| Safe singleton v1.3.0 | `0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552` |
| USDG (6 decimals) | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` |
| POLYDASH | `0x319525528f42167eF7fC18b77b889958080568e4` |

The v1.4.1 singleton (`0x41675C099F32341bf84BFc5382F8B52a5e428277`) is NOT
deployed on 4663 and is NOT used. The module/factory use only Safe
functions whose ABIs are identical in v1.3.0 and v1.4.1
(`execTransactionFromModule`, `enableModule`, `execTransaction`,
`approveHash`, `getTransactionHash`, `setup`, `removeOwner`, `swapOwner`,
`nonce`, `getOwners`, `isModuleEnabled`); verified against
`lib/safe-contracts` v1.4.1 and proven on a fork against the live v1.3.0
singleton.

## Policy model (frontend notes)

- **Caps are in raw token units**, not USD. USDG has 6 decimals:
  Small `$0.10/$1/$7` = `100_000 / 1_000_000 / 7_000_000`;
  Medium `$1/$10/$70` = `1_000_000 / 10_000_000 / 70_000_000`;
  Large `$10/$100/$700` = `10_000_000 / 100_000_000 / 700_000_000`.
  ETH caps are in wei. A cap of `0` means "not allowed".
- **Token key**: `address(0)` = ETH, otherwise the ERC20 address.
- **Day** = `block.timestamp / 1 days`, **week** = `block.timestamp / 7 days`
  (UTC boundaries; caps roll over automatically).
- **Active-hours window**: UTC hour `(block.timestamp / 3600) % 24`;
  `startHour == endHour` means always (so `0/0` = always); overnight
  windows (e.g. `22 → 6`) work.
- **ERC20 `transfer` / `transferFrom`**: the amount in calldata is checked
  against the caps and counted as spent. `transferFrom` may only move the
  Safe's own funds (`from == safe`).
- **ERC20 `approve`**: spender must be allowlisted, amount must fit the
  per-payment cap, and the amount counts as spent immediately (the spender
  could otherwise drain the allowance off-chain without the module ever
  seeing a transfer).
- **Other calldata** to an allowlisted target passes the ETH value check
  only (value must fit the ETH per-payment cap when `value > 0`).
- **Refusals**: `DelegateCall`, target == module, target == Safe itself.
- **Admin** (`setKeyPolicy`, `setTokenCaps`, `setAllowedTarget`,
  `revokeKey`, `rotateKey`, `setBackupKey`, `setFrozen`/`unfreeze`,
  `cancelOwnerRotation`) is callable ONLY by the Safe itself
  (`msg.sender == safe`), i.e. via an owner-signed Safe transaction.
  The agent key can never raise its own limits.
- **Presets set USDG caps only**; ETH caps are `0` under presets (the
  agent cannot move ETH from the Safe until the owner sets an ETH cap via
  `setTokenCaps`). Add other tokens with `createWallet` + a full
  `PolicyInput`.
- **Recovery**: `initiateOwnerRotation` (backup key only) → 2-day timelock
  (`ROTATION_TIMELOCK = 2 days`) → `completeOwnerRotation` (anyone).
  `cancelOwnerRotation` (owner only). Single-owner wallets only in v1.
- **Factory flow**: setup owners `[factory, user]`, threshold 1 → factory
  executes config txs as owner via pre-approved-hash signatures (`v == 1`)
  → removes itself. Final state: owners `[user]`, threshold `1`, module
  enabled, policy set, factory NOT an owner (asserted in tests).
- **Prediction**: `predictWalletAddress(...)` depends only on `owner` +
  `saltNonce` (the policy is configured after deployment, so it is not
  part of the CREATE2 derivation).

## Key functions

```
module.execute(safe, to, value, data, operation)   // agent key only, Operation.Call = 0
module.setKeyPolicy(safe, key, expiry, startHour, endHour)
module.setTokenCaps(safe, key, token, (perPayment, daily, weekly))
module.setAllowedTarget(safe, target, allowed)
module.revokeKey(safe, key)
module.rotateKey(safe, oldKey, newKey)              // wallet + registration unchanged
module.setBackupKey(safe, backupKey)
module.setFrozen(safe, frozen) / module.unfreeze(safe)
module.initiateOwnerRotation(safe, newOwner)        // backup key only
module.cancelOwnerRotation(safe)                    // owner only
module.completeOwnerRotation(safe)                  // anyone, after 2 days
module.getSpent(safe, key, token) -> (dailySpent, weeklySpent, day, week)
module.getPolicy(safe, key) / getTokenCaps(...) / getPolicyTokens(...) / isKeyActive(...)
factory.createWallet(owner, backupKey, agentKey, policy, saltNonce) -> safe
factory.createWalletWithPreset(owner, backupKey, agentKey, preset, allowedTargets, saltNonce)
factory.predictWalletAddress(owner, backupKey, agentKey, policy, saltNonce) -> safe
factory.presetCaps(preset)  // 0 Small, 1 Medium, 2 Large
factory.presetPolicy(preset, allowedTargets)
```

Events: `KeyPolicySet`, `TokenCapsSet`, `AllowedTargetSet`, `KeyRevoked`,
`KeyRotated`, `BackupKeySet`, `Frozen`/`Unfrozen`,
`Executed(safe, key, target, token, amount, value)`,
`RotationInitiated`/`RotationCancelled`/`RotationCompleted`,
`WalletCreated(safe, owner, agentKey)`.

## Tests

```bash
forge test --match-path test/agent-wallet/PolypadSessionKeyModule.t.sol
forge test --match-path test/agent-wallet/PolypadSessionKeyModule.invariants.t.sol
FORK_RPC=https://robinhood.drpc.org FOUNDRY_PROFILE=fork \
  forge test --match-contract AgentWalletForkTest
```

## Deploy (mainnet — needs the deployer key; DO NOT run without Jon's go-ahead)

```bash
CONFIRM_AGENT_WALLETS_DEPLOY=yes \
forge script script/DeployAgentWallets.s.sol \
  --rpc-url https://robinhood.drpc.org --broadcast --private-key 0x...
```

The deployer key must be a funded EOA (gas is ~cents at ~0.02 gwei).
After deploy, record the addresses in `deployments/robinhood-chain.json`
and verify on Sourcify:

```bash
forge verify-contract --verifier sourcify --chain-id 4663 \
  --compiler-version 0.8.24 --optimizer-runs 200 --via-ir --evm-version cancun \
  <MODULE_ADDRESS> src/agent-wallet/PolypadSessionKeyModule.sol:PolypadSessionKeyModule
forge verify-contract --verifier sourcify --chain-id 4663 \
  --compiler-version 0.8.24 --optimizer-runs 200 --via-ir --evm-version cancun \
  --constructor-args $(cast abi-encode "constructor(address,address,address)" \
    0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552 \
    0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 <MODULE_ADDRESS>) \
  <FACTORY_ADDRESS> src/agent-wallet/PolypadWalletFactory.sol:PolypadWalletFactory
```

Note: `--via-ir` + optimizer 200 + cancun must match the build
(`foundry.toml`: `optimizer = true`, `optimizer_runs = 200`,
`via_ir = true`, `evm_version = "cancun"`).

## Deployed addresses (Robinhood Chain, chain 4663)

The live contract addresses, kept here so `deployments/robinhood-chain.json`
never cites an address that appears in no file. "Current" is the version
the live wallets use; "superseded" is the earlier deployment it replaced.

| Contract | Address | Status |
| --- | --- | --- |
| PolypadSessionKeyModule | 0xEf35250C21308e7d8D57FF1c5a7A5cA5802fB20e | current (v1) |
| PolypadWalletFactory | 0xf564A62EA3553f777E6a415E14D9CBe871F5b868 | current (v1) |
| PolypadSessionKeyModuleV2 | 0xA8eEa6e2EB81ae31d95566dC28F7e4BC1bb7Aec9 | superseded |
| PolypadSessionKeyModuleV2 | 0xB8A927dfd18D87f5a041706b14424CBBA59Db270 | current (v2) |
| PolypadAgent4337Module | 0x987bBCBcD83b023361DB96967D74A32672FfdaF7 | superseded |
| PolypadAgent4337Module | 0x49F49C72FE7B3A7EE418c5936Bd84af2dB57c8E5 | current (v2) |
| PolypadPaymaster | 0xaD8ac233C8307D18dc2136ACF16502a0b856911F | superseded |
| PolypadPaymaster | 0x03db6aaf03CAb9B4DA5fc27BF3C20fAC333e86EA | current (v2, unfunded — do not fund) |
| PolypadWalletFactoryV2 | 0x1e32825c6Dc7C14b72ae2bbC6e6a4Fe4De50e6Ae | superseded |
| PolypadWalletFactoryV2 | 0x944E225D5f53c25aa4C019CFD9B42f0a40b9AC22 | current (v2) |
