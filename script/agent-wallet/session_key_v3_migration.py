#!/usr/bin/env python3
"""Pre-sign check + calldata builder for the PolypadSessionKeyModuleV3 migration.

READ-ONLY. This script never signs, sends or broadcasts anything. It only runs
`cast call` / `cast code` / `cast logs` (eth_call, eth_getCode, eth_getLogs).

Procedure (review B1): deploy V3 and PolypadAgent4337ModuleV3, then run
this script with the REAL deployed addresses. It refuses to print calldata if
any check fails.

Checks (all must pass):
  global
    - chain id == 4663 (Robinhood Chain)
    - on-chain runtime code of V3 == the local build artifact (keccak256)
    - on-chain runtime code of the new 4337 module == the local build artifact
      with its immutable slots masked (keccak256)
    - new4337.SESSION_KEY_MODULE() == V3
    - new4337.SUPPORTED_ENTRYPOINT() == 0x0000000071727De22E5E9d8BAf0edAc6f37da032
  per wallet
    - Safe modules are exactly [old 4337 0x49F4…c8E5, V2 0xB8A9…b270]
      (the disableModule prev pointers depend on this) and the fallback handler
      is the old 4337 module
    - V2 agent key has a policy; no pending V2 owner rotation
    - V2 getSpent(wallet, key, token) == 0 for every capped token (no
      double-cap day, review question c)
    - no allowlisted target is an enabled module / V3 / new4337 / the wallet
    - an eth_call of the owner's execTransaction (pre-validated signature,
      from = owner, threshold 1) returns true

V3's expected hash comes from DeploySessionKeyV3.s.sol's own compilation unit
(the exact bytecode that script deploys); the 4337 module is compared to its
out/ artifact. Run from the repo root at the deployment commit:
  forge build                                 # then
  python3 script/agent-wallet/session_key_v3_migration.py \
      --rpc https://rpc.mainnet.chain.robinhood.com \
      --v3 <deployed V3> --new4337 <deployed 4337 V3> \
      --wallet 0x655E6F7B3392e20F77FFFA40Db2D755F0294065F \
      --wallet 0xE36AF524B15AD3e6F321EC76B1f7cBd52e7c5FB1 \
      --wallet 0x76106BFBE487402A381Ca8b7411EF7262D7DE70f \
      --out migration.json
"""
import argparse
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


def artifact(path, name):
    with open(path) as f:
        a = json.load(f)
    d = a["deployedBytecode"]
    return d["object"], d.get("immutableReferences", {})


def expected_v3_hash():
    """keccak256(type(PolypadSessionKeyModuleV3).runtimeCode) from the deploy
    script's own compilation unit (no RPC, nothing broadcast)."""
    r = subprocess.run(["forge", "script", "script/agent-wallet/DeploySessionKeyV3.s.sol",
                        "--sig", "expectedV3RuntimeHash()"], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError("forge script expectedV3RuntimeHash(): " + r.stderr.strip()[-400:])
    for line in r.stdout.splitlines():
        if "bytes32" in line and "0x" in line:
            return "0x" + line.split("0x")[1].strip()[:64]
    raise RuntimeError("could not parse expectedV3RuntimeHash() output")


def mask(code_hex, refs):
    b = bytearray(bytes.fromhex(code_hex[2:] if code_hex.startswith("0x") else code_hex))
    for lst in refs.values():
        for r in lst:
            b[r["start"]: r["start"] + r["length"]] = bytes(r["length"])
    return "0x" + b.hex()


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
    ap.add_argument("--artifacts", default="out")
    a = ap.parse_args()
    rpc, v3, n4337 = a.rpc, sh("to-check-sum-address", a.v3), sh("to-check-sum-address", a.new4337)

    print("global checks", file=sys.stderr)
    check(int(sh("chain-id", "--rpc-url", rpc)) == CHAIN_ID, f"chain id == {CHAIN_ID}")
    expected_v3 = expected_v3_hash()
    v3_code = sh("code", "--rpc-url", rpc, v3)
    check(v3_code not in ("0x", "") and keccak(v3_code) == expected_v3,
          f"V3 {v3} runtime code hash == DeploySessionKeyV3 build ({expected_v3})")
    m_art, m_refs = artifact(f"{a.artifacts}/PolypadAgent4337ModuleV3.sol/PolypadAgent4337ModuleV3.json", "4337")
    m_code = sh("code", "--rpc-url", rpc, n4337)
    check(m_code not in ("0x", "") and keccak(mask(m_code, m_refs)) == keccak(m_art),
          f"new4337 {n4337} runtime code hash (immutables masked) == build")
    if m_code not in ("0x", ""):
        check(addr_eq(call(rpc, n4337, "SESSION_KEY_MODULE()(address)"), v3), "new4337.SESSION_KEY_MODULE() == V3")
        check(addr_eq(call(rpc, n4337, "SUPPORTED_ENTRYPOINT()(address)"), ENTRYPOINT),
              f"new4337.SUPPORTED_ENTRYPOINT() == {ENTRYPOINT}")
    check(sh("code", "--rpc-url", rpc, MULTISEND_CALL_ONLY) not in ("0x", ""), "MultiSendCallOnly v1.4.1 has code")
    if failures:
        sys.exit(f"REFUSED: {len(failures)} global check(s) failed; no calldata printed")

    latest = int(sh("block-number", "--rpc-url", rpc))
    result = {"chainId": CHAIN_ID, "block": latest, "v3": v3, "new4337": n4337, "wallets": []}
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
            bad = addr_eq(t, w) or addr_eq(t, v3) or addr_eq(t, n4337) or \
                first_word(call(rpc, w, "isModuleEnabled(address)(bool)", t)) == "true"
            check(not bad, f"target {t} is not a module / V3 / new4337 / the wallet")
        backup = call(rpc, V2, "backupKey(address)(address)", w)
        frozen = first_word(call(rpc, V2, "frozen(address)(bool)", w)) == "true"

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
