#!/usr/bin/env python3
"""Pre-sign check + calldata builder for the PolypadSessionKeyModuleV3 migration.

READ-ONLY. This script never signs, sends or broadcasts anything. It only runs
`cast call` / `cast code` / `cast logs` (eth_call, eth_getCode, eth_getLogs).

Procedure (review B1): deploy V3 and PolypadAgent4337ModuleV3 with
script/agent-wallet/DeploySessionKeyV3.s.sol, then run this script with the
REAL deployed addresses. It refuses to print calldata if any check fails.

PINNED TO THE REVIEWED BYTECODE (review round 2, P1). The expected code hashes
are hard-coded below (PINNED_*), not rebuilt from whatever tree and compiler
happen to be on the signer's machine. The on-chain code is compared to them, so
a tampered or differently built contract is refused no matter where the script
runs. solc is pinned to =0.8.38 for these files in foundry.toml; the hashes were
produced with forge 1.9.0 + solc 0.8.38 via_ir=false (the deploy script's
compilation unit) and cross-checked against code deployed on a local fork of
Robinhood Chain. Deploy ONLY with the script above (forge create would use the
standalone via_ir artifact for V3 and the hash check would refuse it).

Optional commit pin (the commit cannot contain its own hash, so it is a flag):
  --reviewed-commit <full sha>   require `git rev-parse HEAD` == sha and a clean
                                 work tree (broadcast/ is ignored), and (--verify-local-build, implied)
                                 that a local rebuild reproduces the pinned V3 hash.
Without it the on-chain-code-vs-pinned-hash comparison is the gate.

Checks (all must pass):
  global
    - chain id == 4663 (Robinhood Chain)
    - on-chain runtime code of V3 hashes to PINNED_V3_RUNTIME_HASH
    - on-chain runtime code of the new 4337 module, with its 10 immutable words
      zeroed, hashes to PINNED_4337V3_MASKED_HASH, and those words hold exactly
      the EntryPoint (6) / V3 (4) addresses
    - new4337.SESSION_KEY_MODULE() == V3
    - new4337.SUPPORTED_ENTRYPOINT() == 0x0000000071727De22E5E9d8BAf0edAc6f37da032
    - the EntryPoint has code, and V3.setAllowedTarget(wallet, EntryPoint, true)
      reverts with TargetForbidden() (review round 2, item 2)
    - (optional) --max-utc-seconds-into-day N: refuse if the chain head is later
      than N seconds after 00:00 UTC (see TOCTOU below)
  per wallet
    - Safe modules are exactly [old 4337 0x49F4…c8E5, V2 0xB8A9…b270]
      (the disableModule prev pointers depend on this) and the fallback handler
      is the old 4337 module
    - V2 agent key has a policy; no pending V2 owner rotation
    - V2 getSpent(wallet, key, token) == 0 for every capped token (no
      double-cap day, review question c)
    - no allowlisted target is an enabled module / V3 / new4337 / the EntryPoint / the wallet
    - an eth_call of the owner's execTransaction (pre-validated signature,
      from = owner, threshold 1) returns true

TOCTOU (review round 2, item 4): the V2 getSpent == 0 check is a snapshot. The
agent key can still spend on V2 between this check and the Safe tx being mined,
and V3 would then allow a second cap the same UTC day. A guard call inside the
batch would need a new contract (own deploy and review), so it is NOT added.
Mitigations: (1) run this script and execute right after 00:00 UTC, use
--max-utc-seconds-into-day 900 to enforce it; (2) or freeze V2 first with an
owner tx (V2.setFrozen(wallet, true), calldata in docs/security/session-key-v3.md),
re-run with --v2-frozen-for-migration, which requires V2 frozen on every wallet
and then does NOT copy the frozen flag to V3.

Usage, from the repo root:
  python3 script/agent-wallet/session_key_v3_migration.py \
      --rpc https://rpc.mainnet.chain.robinhood.com \
      --v3 <deployed V3> --new4337 <deployed 4337 V3> \
      --wallet 0x655E6F7B3392e20F77FFFA40Db2D755F0294065F \
      --wallet 0xE36AF524B15AD3e6F321EC76B1f7cBd52e7c5FB1 \
      --wallet 0x76106BFBE487402A381Ca8b7411EF7262D7DE70f \
      --reviewed-commit <sha> --max-utc-seconds-into-day 900 --out migration.json
"""
import argparse
import datetime
import json
import subprocess
import sys

CHAIN_ID = 4663
ENTRYPOINT = "0x0000000071727De22E5E9d8BAf0edAc6f37da032"
V2 = "0xB8A927dfd18D87f5a041706b14424CBBA59Db270"
OLD4337 = "0x49F49C72FE7B3A7EE418c5936Bd84af2dB57c8E5"
MULTISEND_CALL_ONLY = "0x9641d764fc13c8B624c04430C7356C1C7C8102e2"  # v1.4.1
SENTINEL = "0x0000000000000000000000000000000000000001"
ZERO = "0x0000000000000000000000000000000000000000"
FALLBACK_SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5"
# Reviewed bytecode (solc 0.8.38, optimizer 200 runs, evm cancun, via_ir=false, bytecode_hash=None —
# repinned Dec 21, 2026: ipfs metadata made the runtime hash depend on the build context's source
# set, so no single pin could match test, deploy and rebuild; code body is unchanged, only the
# 41-byte metadata trailer is gone). Recompute with the commands in docs/security/session-key-v3.md
# if ANY source under src/agent-wallet/PolypadSessionKeyModuleV3.sol or PolypadAgent4337ModuleV3.sol changes.
PINNED_V3_RUNTIME_HASH = "0x8c92e972478b719a1abbc217698d430e07be9c907e8edb25b0bd3fe7a2883af1"
PINNED_4337V3_MASKED_HASH = "0x6c83892caa9e24e2a643f2bf13ba8a776d1f2b467889770e2d3b847c0eb8ffdb"
PINNED_4337V3_ENTRYPOINT_OFFSETS = [413, 1166, 1498, 2249, 2492, 4043]  # immutable SUPPORTED_ENTRYPOINT
PINNED_4337V3_V3_OFFSETS = [680, 4326, 4601, 4794]  # immutable SESSION_KEY_MODULE
PINNED_4337V3_CODE_LENGTH = 8824
V2_DEPLOY_BLOCK = 121006488
LOG_CHUNK = 9_000_000

failures = []


def sh(*args):
    r = subprocess.run(["cast", *args], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"cast {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout.strip()


def check(cond, msg):
    print(("  ok    " if cond else "  FAIL  ") + msg, file=sys.stderr)
    if not cond:
        failures.append(msg)
    return cond


def addr_eq(a, b):
    return a.lower() == b.lower()


def call(rpc, to, sig, *args):
    return sh("call", "--rpc-url", rpc, to, sig, *args)


def parse_addr_list(s):
    s = s.split("\n")[0].strip().strip("[]")
    return [x.strip() for x in s.split(",") if x.strip()]


def first_word(s):
    return s.split()[0] if s else s


def keccak(hexstr):
    return sh("keccak", hexstr)


def local_v3_hash():
    """keccak256(type(PolypadSessionKeyModuleV3).runtimeCode) from the deploy
    script's own compilation unit (no RPC, nothing broadcast). Only used with
    --reviewed-commit / --verify-local-build."""
    r = subprocess.run(["forge", "script", "script/agent-wallet/DeploySessionKeyV3.s.sol",
                        "--sig", "expectedV3RuntimeHash()"], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError("forge script expectedV3RuntimeHash(): " + r.stderr.strip()[-400:])
    for line in r.stdout.splitlines():
        if "bytes32" in line and "0x" in line:
            return "0x" + line.split("0x")[1].strip()[:64]
    raise RuntimeError("could not parse expectedV3RuntimeHash() output")


def mask_4337(code_hex, ep, v3):
    """Zero the pinned immutable words of the 4337 module after checking that each holds the expected
    address. Returns (masked_hex, problems)."""
    b = bytearray(bytes.fromhex(code_hex[2:] if code_hex.startswith("0x") else code_hex))
    problems = []
    if len(b) != PINNED_4337V3_CODE_LENGTH:
        problems.append(f"code length {len(b)} != pinned {PINNED_4337V3_CODE_LENGTH}")
        return "0x" + b.hex(), problems
    for offs, want, name in ((PINNED_4337V3_ENTRYPOINT_OFFSETS, ep, "EntryPoint"), (PINNED_4337V3_V3_OFFSETS, v3, "V3")):
        for o in offs:
            word = bytes(b[o:o + 32])
            if word != bytes(12) + bytes.fromhex(want[2:]):
                problems.append(f"immutable word at {o} is not the {name} address")
            b[o:o + 32] = bytes(32)
    return "0x" + b.hex(), problems


def expect_revert(rpc, frm, to, sig, args, error_sig):
    """eth_call that must revert with the 4-byte selector of error_sig."""
    r = subprocess.run(["cast", "call", "--rpc-url", rpc, "--from", frm, to, sig, *args],
                       capture_output=True, text=True)
    want = sh("sig", error_sig)
    return r.returncode != 0 and want in (r.stderr + r.stdout)


def targets_for(rpc, logs_rpc, wallet, latest):
    seen = []
    start = V2_DEPLOY_BLOCK
    while start <= latest:
        end = min(start + LOG_CHUNK - 1, latest)
        out = sh("logs", "--rpc-url", logs_rpc, "--from-block", str(start), "--to-block", str(end),
                 "--address", V2, "AllowedTargetSet(address indexed,address indexed,bool)", wallet, "--json")
        parsed = json.loads(out or "[]")
        if isinstance(parsed, dict):
            if not parsed.get("success", True):
                raise RuntimeError(f"cast logs failed: {parsed.get('errors')}")
            parsed = parsed.get("data") or []
        for log in parsed:
            t = "0x" + log["topics"][2][-40:]
            if t.lower() not in [x.lower() for x in seen]:
                seen.append(t)
        start = end + 1
    return [sh("to-check-sum-address", t) for t in seen
            if first_word(call(rpc, V2, "allowedTargets(address,address)(bool)", wallet, t)) == "true"]


def pack(txs):
    out = ""
    for to, data in txs:
        d = data[2:]
        out += "00" + to[2:].lower() + "%064x" % 0 + "%064x" % (len(d) // 2) + d
    return "0x" + out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rpc", required=True)
    ap.add_argument("--v3", required=True)
    ap.add_argument("--new4337", required=True)
    ap.add_argument("--wallet", action="append", required=True)
    ap.add_argument("--out")
    ap.add_argument("--logs-rpc", help="RPC for eth_getLogs (defaults to --rpc; useful for local forks)")
    ap.add_argument("--reviewed-commit", help="full git sha; require HEAD == sha, a clean tree and a local rebuild "
                    "that reproduces the pinned V3 hash")
    ap.add_argument("--verify-local-build", action="store_true",
                    help="also require a local forge rebuild to reproduce PINNED_V3_RUNTIME_HASH")
    ap.add_argument("--max-utc-seconds-into-day", type=int,
                    help="refuse if the chain head is more than N seconds after 00:00 UTC (TOCTOU mitigation)")
    ap.add_argument("--v2-frozen-for-migration", action="store_true",
                    help="require V2 to be frozen on every wallet (owner froze it first) and do not copy the "
                    "frozen flag to V3")
    a = ap.parse_args()
    rpc, v3, n4337 = a.rpc, sh("to-check-sum-address", a.v3), sh("to-check-sum-address", a.new4337)

    print("global checks", file=sys.stderr)
    check(int(sh("chain-id", "--rpc-url", rpc)) == CHAIN_ID, f"chain id == {CHAIN_ID}")
    if a.reviewed_commit:
        head = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        # `forge script --broadcast` (step A) writes broadcast/DeploySessionKeyV3.s.sol/, which is not tracked and
        # does not affect the build, so it is excluded from the clean-tree check.
        dirty = subprocess.run(["git", "status", "--porcelain", "--", ".", ":(exclude)broadcast"],
                               capture_output=True, text=True).stdout.strip()
        check(head.lower() == a.reviewed_commit.lower(), f"git HEAD {head[:12]} == reviewed commit {a.reviewed_commit[:12]}")
        check(dirty == "", "git work tree is clean" + (f" ({len(dirty.splitlines())} changed paths)" if dirty else ""))
    if a.reviewed_commit or a.verify_local_build:
        local = local_v3_hash()
        check(local == PINNED_V3_RUNTIME_HASH, f"local rebuild V3 hash {local} == pinned {PINNED_V3_RUNTIME_HASH}")
    v3_code = sh("code", "--rpc-url", rpc, v3)
    check(v3_code not in ("0x", "") and keccak(v3_code) == PINNED_V3_RUNTIME_HASH,
          f"V3 {v3} on-chain runtime code hash == pinned {PINNED_V3_RUNTIME_HASH}")
    m_code = sh("code", "--rpc-url", rpc, n4337)
    if m_code not in ("0x", ""):
        masked, problems = mask_4337(m_code, ENTRYPOINT, v3)
        for pr in problems:
            check(False, f"new4337 {pr}")
        check(not problems and keccak(masked) == PINNED_4337V3_MASKED_HASH,
              f"new4337 {n4337} runtime code hash (10 immutable words zeroed) == pinned {PINNED_4337V3_MASKED_HASH}")
        check(addr_eq(call(rpc, n4337, "SESSION_KEY_MODULE()(address)"), v3), "new4337.SESSION_KEY_MODULE() == V3")
        check(addr_eq(call(rpc, n4337, "SUPPORTED_ENTRYPOINT()(address)"), ENTRYPOINT),
              f"new4337.SUPPORTED_ENTRYPOINT() == {ENTRYPOINT}")
    else:
        check(False, f"new4337 {n4337} has code")
    check(sh("code", "--rpc-url", rpc, ENTRYPOINT) not in ("0x", ""), f"EntryPoint {ENTRYPOINT} has code")
    check(expect_revert(rpc, a.wallet[0], v3, "setAllowedTarget(address,address,bool)",
                        [a.wallet[0], ENTRYPOINT, "true"], "TargetForbidden()"),
          "V3.setAllowedTarget(wallet, EntryPoint, true) reverts with TargetForbidden()")
    head_ts = int(sh("block", "--rpc-url", rpc, "latest", "--field", "timestamp"))
    into_day = head_ts % 86400
    if a.max_utc_seconds_into_day is not None:
        check(into_day <= a.max_utc_seconds_into_day,
              f"chain head is {into_day}s after 00:00 UTC (limit {a.max_utc_seconds_into_day}s)")
    else:
        print(f"  note  chain head is {into_day}s after 00:00 UTC; V2 spend between this check and execution is "
              "not guarded (see TOCTOU in the docstring; consider --max-utc-seconds-into-day 900)", file=sys.stderr)
    check(sh("code", "--rpc-url", rpc, MULTISEND_CALL_ONLY) not in ("0x", ""), "MultiSendCallOnly v1.4.1 has code")
    if failures:
        sys.exit(f"REFUSED: {len(failures)} global check(s) failed; no calldata printed")

    latest = int(sh("block-number", "--rpc-url", rpc))
    checked_at = datetime.datetime.fromtimestamp(head_ts, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    result = {"chainId": CHAIN_ID, "block": latest, "blockTimestamp": head_ts, "checkedAtUtc": checked_at,
              "utcSecondsIntoDay": into_day, "v3": v3, "new4337": n4337,
              "pinnedV3RuntimeHash": PINNED_V3_RUNTIME_HASH, "pinned4337V3MaskedHash": PINNED_4337V3_MASKED_HASH,
              "v2FrozenForMigration": a.v2_frozen_for_migration, "wallets": []}
    for w in a.wallet:
        w = sh("to-check-sum-address", w)
        print(f"wallet {w}", file=sys.stderr)
        n0 = len(failures)
        mods = parse_addr_list(call(rpc, w, "getModulesPaginated(address,uint256)(address[],address)", SENTINEL, "10"))
        check(len(mods) == 2 and addr_eq(mods[0], OLD4337) and addr_eq(mods[1], V2),
              f"modules == [old4337, V2] (got {mods})")
        fb = "0x" + sh("storage", "--rpc-url", rpc, w, FALLBACK_SLOT)[-40:]
        check(addr_eq(fb, OLD4337), f"fallback handler == old4337 (got {fb})")
        owners = parse_addr_list(call(rpc, w, "getOwners()(address[])"))
        threshold = int(first_word(call(rpc, w, "getThreshold()(uint256)")))
        check(threshold == 1 and len(owners) == 1, f"single owner, threshold 1 (owners {owners}, threshold {threshold})")
        key = call(rpc, V2, "agentKeyOf(address)(address)", w)
        pol = call(rpc, V2, "getPolicy(address,address)((address,uint256,uint8,uint8,bool))", w, key)
        p = [x.strip().split(" ")[0] for x in pol.strip("()").split(",")]
        check(p[4] == "true", f"V2 policy exists for key {key}")
        rot = call(rpc, V2, "getPendingRotation(address)((address,address,uint256,bool))", w)
        check(rot.strip("()").split(",")[-1].strip() == "false", "no pending V2 owner rotation")
        tokens = parse_addr_list(call(rpc, V2, "getPolicyTokens(address,address)(address[])", w, key))
        caps = []
        for t in tokens:
            cap = first_word(call(rpc, V2, "getTokenCaps(address,address,address)(uint256)", w, key, t))
            spent = first_word(call(rpc, V2, "getSpent(address,address,address)(uint256,uint256)", w, key, t).split("\n")[0])
            check(spent == "0", f"V2 getSpent({t}) == 0 (got {spent})")
            caps.append((t, cap))
        targets = targets_for(rpc, a.logs_rpc or rpc, w, latest)
        for t in targets:
            bad = addr_eq(t, w) or addr_eq(t, v3) or addr_eq(t, n4337) or addr_eq(t, ENTRYPOINT) or \
                first_word(call(rpc, w, "isModuleEnabled(address)(bool)", t)) == "true"
            check(not bad, f"target {t} is not a module / V3 / new4337 / the EntryPoint / the wallet")
        backup = call(rpc, V2, "backupKey(address)(address)", w)
        v2_frozen = first_word(call(rpc, V2, "frozen(address)(bool)", w)) == "true"
        if a.v2_frozen_for_migration:
            check(v2_frozen, "V2 is frozen (owner froze it first); the flag is not copied to V3")
            frozen = False
        else:
            frozen = v2_frozen

        txs = [(w, sh("calldata", "enableModule(address)", v3)),
               (v3, sh("calldata", "setKeyPolicy(address,address,uint256,uint8,uint8)", w, key, p[1], p[2], p[3]))]
        for t, cap in caps:
            txs.append((v3, sh("calldata", "setTokenCaps(address,address,address,(uint256))", w, key, t, f"({cap})")))
        for t in targets:
            txs.append((v3, sh("calldata", "setAllowedTarget(address,address,bool)", w, t, "true")))
        if not addr_eq(backup, ZERO):
            txs.append((v3, sh("calldata", "setBackupKey(address,address)", w, backup)))
        if frozen:
            txs.append((v3, sh("calldata", "setFrozen(address,bool)", w, "true")))
        txs += [(w, sh("calldata", "enableModule(address)", n4337)),
                (w, sh("calldata", "setFallbackHandler(address)", n4337)),
                # module list after the two enables: new4337 -> V3 -> old4337 -> V2 -> SENTINEL
                (w, sh("calldata", "disableModule(address,address)", v3, OLD4337)),
                (w, sh("calldata", "disableModule(address,address)", v3, V2))]
        data = sh("calldata", "multiSend(bytes)", pack(txs))
        nonce = first_word(call(rpc, w, "nonce()(uint256)"))
        if owners:
            sig = "0x" + "%064x" % int(owners[0], 16) + "0" * 64 + "01"
            sim = call(rpc, w, "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)(bool)",
                       MULTISEND_CALL_ONLY, "0", data, "1", "0", "0", "0", ZERO, ZERO, sig, "--from", owners[0]) \
                if len(failures) == n0 else "skipped"
            check(sim == "true", f"eth_call simulation of the owner Safe tx returns true (got {sim})")
        safe_tx_hash = call(rpc, w, "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)",
                            MULTISEND_CALL_ONLY, "0", data, "1", "0", "0", "0", ZERO, ZERO, nonce)
        result["wallets"].append({
            "safe": w, "owner": owners, "agentKey": key, "policyTokens": caps, "targets": targets,
            "backupKey": backup, "frozen": frozen, "calls": len(txs),
            "safeTx": {"to": MULTISEND_CALL_ONLY, "value": 0, "operation": 1, "safeTxGas": 0, "baseGas": 0,
                       "gasPrice": 0, "gasToken": ZERO, "refundReceiver": ZERO, "nonce": int(nonce), "data": data},
            "safeTxHash": safe_tx_hash,
        })

    if failures:
        sys.exit(f"REFUSED: {len(failures)} check(s) failed; no calldata printed")
    out = json.dumps(result, indent=2)
    if a.out:
        with open(a.out, "w") as f:
            f.write(out + "\n")
        print(f"all checks passed; wrote {a.out}", file=sys.stderr)
    else:
        print(out)


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as e:
        sys.exit(f"REFUSED: {e}")
