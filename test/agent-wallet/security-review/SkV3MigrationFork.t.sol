// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Polydash Blockchain Security review: simulate the V3 migration batches on a local
// Robinhood Chain fork (owner impersonated, nothing broadcast).
// Senior Engineer, review round 1 (B1, N1, N3):
// - no predicted addresses: V3 and PolypadAgent4337ModuleV3 are deployed before and
//   each batch is built from the REAL addresses and live V2 state (same steps as
//   script/agent-wallet/session_key_v3_migration.py), after the same pre-sign checks;
// - covers all three V2 wallets, including 0x7610 (N3);
// - the 4337 path uses the new module: self-funded agent ops revert (N1),
//   an owner-funded EntryPoint deposit works.
// Run: FORK_RPC=https://rpc.mainnet.chain.robinhood.com FOUNDRY_PROFILE=fork \
//        forge test --match-contract SkV3MigrationFork -vv
import {Test} from "forge-std/Test.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadSessionKeyModuleV3, EnumOperationV3} from "../../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";
import {PolypadAgent4337ModuleV3} from "../../../src/agent-wallet/PolypadAgent4337ModuleV3.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";

interface ISafe13 {
    function execTransaction(
        address,
        uint256,
        bytes calldata,
        uint8,
        uint256,
        uint256,
        uint256,
        address,
        address,
        bytes memory
    ) external payable returns (bool);
    function getModulesPaginated(address, uint256) external view returns (address[] memory, address);
    function isModuleEnabled(address) external view returns (bool);
    function getOwners() external view returns (address[] memory);
}

interface IERC20F {
    function allowance(address, address) external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
}

interface IEP {
    function handleOps(PackedUserOperation[] calldata, address payable) external;
    function getNonce(address, uint192) external view returns (uint256);
    function depositTo(address) external payable;
    function balanceOf(address) external view returns (uint256);
}

contract SkV3MigrationFork is Test {
    address constant DEPLOYER = 0x9a21c75aC263cC43125E70200636f6397f8776d0;
    address constant V2 = 0xB8A927dfd18D87f5a041706b14424CBBA59Db270;
    address constant OLD4337 = 0x49F49C72FE7B3A7EE418c5936Bd84af2dB57c8E5;
    address constant MULTISEND = 0x9641d764fc13c8B624c04430C7356C1C7C8102e2;
    address constant EP = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant PD = 0x319525528f42167eF7fC18b77b889958080568e4;
    address constant ESCROW = 0x4fce4b5F7F3ce323861883a2449B172Ca792918B;
    address constant W1 = 0x655E6F7B3392e20F77FFFA40Db2D755F0294065F;
    address constant K1 = 0xC1429efa49BEDd66Ae0770373469Bda956AA9cF2;
    address constant W2 = 0xE36AF524B15AD3e6F321EC76B1f7cBd52e7c5FB1;
    address constant K2 = 0x7B907f99F9b0Ad311864970C4c3AB9473aeD577c;
    address constant W3 = 0x76106BFBE487402A381Ca8b7411EF7262D7DE70f;
    address constant K3 = 0x29A06C1CF960c6AF76E42F586817116A2114f3f3;
    bytes32 constant FALLBACK_SLOT = 0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5;
    address attacker = address(0xBEEF);
    address recipient = address(uint160(uint256(keccak256("sk-v3-review-recipient"))));

    function _fork() internal returns (bool) {
        string memory rpc = vm.envOr("FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return false;
        vm.createSelectFork(rpc);
        return true;
    }

    // ---- Step A: deploy (any nonce) ----
    function _deploy() internal returns (address v3, address m4337) {
        vm.startPrank(DEPLOYER);
        v3 = address(new PolypadSessionKeyModuleV3());
        m4337 = address(new PolypadAgent4337ModuleV3(EP, v3));
        vm.stopPrank();
    }

    // ---- Step B: pre-sign checks (mirror of session_key_v3_migration.py) ----
    function _presign(address v3, address m4337, address w) internal view returns (bool) {
        if (keccak256(v3.code) != keccak256(type(PolypadSessionKeyModuleV3).runtimeCode)) return false;
        if (m4337.code.length == 0) return false;
        if (PolypadAgent4337ModuleV3(payable(m4337)).SESSION_KEY_MODULE() != v3) return false;
        if (PolypadAgent4337ModuleV3(payable(m4337)).SUPPORTED_ENTRYPOINT() != EP) return false;
        address[] memory m = _modules(w);
        if (m.length != 2 || m[0] != OLD4337 || m[1] != V2) return false;
        if (_fallback(w) != OLD4337) return false;
        PolypadSessionKeyModuleV2 v2 = PolypadSessionKeyModuleV2(V2);
        address key = v2.agentKeyOf(w);
        address[] memory toks = v2.getPolicyTokens(w, key);
        for (uint256 i; i < toks.length; i++) {
            (uint256 spent,) = v2.getSpent(w, key, toks[i]);
            if (spent != 0) return false;
        }
        return true;
    }

    // ---- Step C: build the batch from REAL addresses + live V2 state ----
    function _batch(address w, address v3, address m4337, address[] memory candidateTargets)
        internal
        view
        returns (bytes memory)
    {
        bytes memory packed = bytes.concat(
            _tx(w, abi.encodeWithSignature("enableModule(address)", v3)),
            _policyTxs(w, v3),
            _capTxs(w, v3),
            _targetTxs(w, v3, candidateTargets),
            _backupTx(w, v3),
            _tailTxs(w, v3, m4337)
        );
        return abi.encodeWithSignature("multiSend(bytes)", packed);
    }

    function _policyTxs(address w, address v3) internal view returns (bytes memory) {
        PolypadSessionKeyModuleV2 v2 = PolypadSessionKeyModuleV2(V2);
        address key = v2.agentKeyOf(w);
        PolypadSessionKeyModuleV2.KeyPolicy memory p = v2.getPolicy(w, key);
        return
            _tx(v3, abi.encodeCall(PolypadSessionKeyModuleV3.setKeyPolicy, (w, key, p.expiry, p.startHour, p.endHour)));
    }

    function _capTxs(address w, address v3) internal view returns (bytes memory packed) {
        PolypadSessionKeyModuleV2 v2 = PolypadSessionKeyModuleV2(V2);
        address key = v2.agentKeyOf(w);
        address[] memory toks = v2.getPolicyTokens(w, key);
        for (uint256 i; i < toks.length; i++) {
            uint256 cap = v2.getTokenCaps(w, key, toks[i]).daily;
            packed = bytes.concat(packed, _capTx(v3, w, key, toks[i], cap));
        }
    }

    function _capTx(address v3, address w, address key, address tok, uint256 cap) internal pure returns (bytes memory) {
        return _tx(
            v3,
            abi.encodeCall(
                PolypadSessionKeyModuleV3.setTokenCaps, (w, key, tok, PolypadSessionKeyModuleV3.DailyCap(cap))
            )
        );
    }

    function _targetTxs(address w, address v3, address[] memory candidateTargets)
        internal
        view
        returns (bytes memory packed)
    {
        for (uint256 i; i < candidateTargets.length; i++) {
            if (PolypadSessionKeyModuleV2(V2).allowedTargets(w, candidateTargets[i])) {
                packed = bytes.concat(
                    packed,
                    _tx(v3, abi.encodeCall(PolypadSessionKeyModuleV3.setAllowedTarget, (w, candidateTargets[i], true)))
                );
            }
        }
    }

    function _backupTx(address w, address v3) internal view returns (bytes memory) {
        address b = PolypadSessionKeyModuleV2(V2).backupKey(w);
        if (b == address(0)) return "";
        return _tx(v3, abi.encodeCall(PolypadSessionKeyModuleV3.setBackupKey, (w, b)));
    }

    function _tailTxs(address w, address v3, address m4337) internal pure returns (bytes memory) {
        return bytes.concat(
            _tx(w, abi.encodeWithSignature("enableModule(address)", m4337)),
            _tx(w, abi.encodeWithSignature("setFallbackHandler(address)", m4337)),
            _tx(w, abi.encodeWithSignature("disableModule(address,address)", v3, OLD4337)),
            _tx(w, abi.encodeWithSignature("disableModule(address,address)", v3, V2))
        );
    }

    function _tx(address to, bytes memory data) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(0), to, uint256(0), data.length, data);
    }

    function _ownerExec(address w, bytes memory batch) internal {
        address owner = ISafe13(w).getOwners()[0];
        bytes memory sig = abi.encodePacked(uint256(uint160(owner)), bytes32(0), uint8(1)); // pre-validated (msg.sender == owner)
        vm.prank(owner);
        bool ok = ISafe13(w).execTransaction(MULTISEND, 0, batch, 1, 0, 0, 0, address(0), address(0), sig);
        assertTrue(ok, "batch");
    }

    function _modules(address w) internal view returns (address[] memory m) {
        (m,) = ISafe13(w).getModulesPaginated(address(1), 10);
    }

    function _fallback(address w) internal view returns (address) {
        return address(uint160(uint256(vm.load(w, FALLBACK_SLOT))));
    }

    function _t1() internal pure returns (address[] memory t) {
        t = new address[](3);
        t[0] = USDG;
        t[1] = PD;
        t[2] = ESCROW;
    }

    function _t2() internal pure returns (address[] memory t) {
        t = new address[](1);
        t[0] = DEPLOYER;
    }

    function _t3() internal pure returns (address[] memory t) {
        t = new address[](3);
        t[0] = 0xDb5544a977b0dF881268746F2C47F049da579486;
        t[1] = 0x514e352A12F3DB3d4cA649dD328776390e1725eF;
        t[2] = 0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b;
    }

    function _migrate(address w, address[] memory targets) internal returns (address v3, address m4337) {
        (v3, m4337) = _deploy();
        assertTrue(_presign(v3, m4337, w), "pre-sign checks");
        _ownerExec(w, _batch(w, v3, m4337, targets));
        address[] memory m = _modules(w);
        assertEq(m.length, 2);
        assertEq(m[0], m4337);
        assertEq(m[1], v3);
        assertFalse(ISafe13(w).isModuleEnabled(V2));
        assertFalse(ISafe13(w).isModuleEnabled(OLD4337));
        assertEq(_fallback(w), m4337);
        _assertPolicyCopied(w, v3, targets);
    }

    function _assertPolicyCopied(address w, address v3, address[] memory targets) internal view {
        PolypadSessionKeyModuleV2 v2 = PolypadSessionKeyModuleV2(V2);
        PolypadSessionKeyModuleV3 n = PolypadSessionKeyModuleV3(v3);
        address key = v2.agentKeyOf(w);
        assertEq(n.agentKeyOf(w), key);
        assertEq(n.getPolicy(w, key).expiry, v2.getPolicy(w, key).expiry);
        assertEq(n.getPolicy(w, key).startHour, v2.getPolicy(w, key).startHour);
        assertEq(n.getPolicy(w, key).endHour, v2.getPolicy(w, key).endHour);
        address[] memory toks = v2.getPolicyTokens(w, key);
        assertEq(n.getPolicyTokens(w, key).length, toks.length);
        for (uint256 i; i < toks.length; i++) {
            assertEq(n.getTokenCaps(w, key, toks[i]).daily, v2.getTokenCaps(w, key, toks[i]).daily);
        }
        for (uint256 i; i < targets.length; i++) {
            assertEq(n.allowedTargets(w, targets[i]), v2.allowedTargets(w, targets[i]));
        }
        assertEq(n.backupKey(w), v2.backupKey(w));
        assertEq(n.frozen(w), v2.frozen(w));
        assertTrue(n.isKeyActive(w, key));
    }

    function test_fork_migrate_655E_policyMatch_H1Blocked() public {
        if (!_fork()) return;
        assertEq(IERC20F(USDG).balanceOf(W1), 9_750_000);
        (address v3,) = _migrate(W1, _t1());
        PolypadSessionKeyModuleV3 n = PolypadSessionKeyModuleV3(v3);
        vm.prank(K1);
        n.execute(W1, USDG, 0, abi.encodeWithSelector(0xa9059cbb, recipient, 1e6), EnumOperationV3.Call);
        assertEq(IERC20F(USDG).balanceOf(recipient), 1e6);
        vm.prank(K1);
        vm.expectRevert(
            abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0xd73dd623))
        );
        n.execute(W1, USDG, 0, abi.encodeWithSelector(bytes4(0xd73dd623), attacker, 1e30), EnumOperationV3.Call);
        vm.prank(K1);
        vm.expectRevert(); // V2 is disabled on the Safe
        PolypadSessionKeyModuleV2(V2)
            .execute(W1, USDG, 0, abi.encodeWithSelector(0xa9059cbb, recipient, 1), EnumOperationV2.Call);
        assertEq(IERC20F(USDG).allowance(W1, attacker), 0);
    }

    function test_fork_migrate_E36A() public {
        if (!_fork()) return;
        (address v3,) = _migrate(W2, _t2());
        assertEq(PolypadSessionKeyModuleV3(v3).getTokenCaps(W2, K2, USDG).daily, 1e6);
        assertEq(PolypadSessionKeyModuleV3(v3).getTokenCaps(W2, K2, address(0)).daily, 5e13);
        assertFalse(PolypadSessionKeyModuleV3(v3).allowedTargets(W2, USDG));
    }

    /// N3: the third V2 wallet (Safe 1.3.0, owner 0x9a21, modules [old4337, V2]).
    function test_fork_migrate_7610() public {
        if (!_fork()) return;
        assertEq(ISafe13(W3).getOwners()[0], DEPLOYER);
        (address v3,) = _migrate(W3, _t3());
        PolypadSessionKeyModuleV3 n = PolypadSessionKeyModuleV3(v3);
        assertEq(n.getTokenCaps(W3, K3, USDG).daily, 5000e6);
        assertEq(n.backupKey(W3), 0x976A793c51C5266382B6A949D8C3F13428bC8Aa5);
        assertFalse(n.allowedTargets(W3, USDG));
        // ETH cap 0: the key cannot move the wallet's 0.01 ETH
        vm.prank(K3);
        vm.expectRevert(PolypadSessionKeyModuleV3.CapExceeded.selector);
        n.execute(W3, 0xDb5544a977b0dF881268746F2C47F049da579486, 1, "", EnumOperationV3.Call);
    }

    /// B1: the deployer nonce moves before step A. Because the batch is built from the
    /// real addresses after deployment, wiring is still correct.
    function test_fork_nonceShift_realAddresses_wiringCorrect() public {
        if (!_fork()) return;
        vm.setNonce(DEPLOYER, vm.getNonce(DEPLOYER) + 3);
        _migrate(W1, _t1());
    }

    /// B1: the pre-sign checks reject wrong wiring (swapped, empty, or mismatched module).
    function test_fork_presign_rejectsWrongWiring() public {
        if (!_fork()) return;
        (address v3, address m4337) = _deploy();
        assertFalse(_presign(m4337, v3, W1), "swapped");
        assertFalse(_presign(makeAddr("noCodeV3"), m4337, W1), "empty V3");
        vm.prank(DEPLOYER);
        address other4337 = address(new PolypadAgent4337ModuleV3(EP, address(0xdead)));
        assertFalse(_presign(v3, other4337, W1), "4337 points elsewhere");
        // V2 spent today > 0 -> refuse (review question c)
        deal(USDG, W1, 50e6);
        vm.prank(W1);
        PolypadSessionKeyModuleV2(V2).setAllowedTarget(W1, recipient, true);
        vm.prank(K1);
        PolypadSessionKeyModuleV2(V2)
            .execute(W1, USDG, 0, abi.encodeWithSelector(0xa9059cbb, recipient, 1e6), EnumOperationV2.Call);
        assertFalse(_presign(v3, m4337, W1), "V2 spent today");
    }

    /// N1 on the live wallet: after migration a self-funded agent op reverts; an
    /// owner-funded EntryPoint deposit lets it run; H1 via 4337 stays blocked.
    function test_fork_migrate_655E_4337Path() public {
        if (!_fork()) return;
        (address v3, address m4337) = _migrate(W1, _t1());
        uint256 pk = 0xA6E17;
        address tk = vm.addr(pk);
        vm.prank(W1);
        PolypadSessionKeyModuleV3(v3).rotateKey(W1, K1, tk); // fork only: a key we can sign with
        vm.deal(W1, 1 ether);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = _op(W1, tk, v3, m4337, abi.encodeWithSelector(0xa9059cbb, recipient, 1e6), pk);
        vm.prank(address(0xB0B), address(0xB0B));
        vm.expectRevert(); // AA23: AgentOpMustNotPrefund
        IEP(EP).handleOps(ops, payable(address(0xB0B)));
        assertEq(W1.balance, 1 ether);

        IEP(EP).depositTo{value: 0.01 ether}(W1); // owner-sized gas budget
        ops[0] = _op(W1, tk, v3, m4337, abi.encodeWithSelector(0xa9059cbb, recipient, 1e6), pk);
        vm.prank(address(0xB0B), address(0xB0B));
        IEP(EP).handleOps(ops, payable(address(0xB0B)));
        assertEq(IERC20F(USDG).balanceOf(recipient), 1e6, "USDG transfer via new 4337");
        assertEq(W1.balance, 1 ether, "Safe ETH untouched");

        ops[0] = _op(W1, tk, v3, m4337, abi.encodeWithSelector(bytes4(0xd73dd623), attacker, 1e30), pk);
        vm.prank(address(0xB0B), address(0xB0B));
        IEP(EP).handleOps(ops, payable(address(0xB0B)));
        assertEq(IERC20F(USDG).allowance(W1, attacker), 0, "H1 via 4337 blocked");
    }

    function _op(address w, address k, address v3, address m4337, bytes memory data, uint256 pk)
        internal
        view
        returns (PackedUserOperation memory op)
    {
        op.sender = w;
        op.nonce = IEP(EP).getNonce(w, 0);
        op.accountGasLimits = bytes32((uint256(500_000) << 128) | 500_000);
        op.preVerificationGas = 100_000;
        op.gasFees = bytes32((uint256(0.1 gwei) << 128) | 0.1 gwei);
        bytes memory inner =
            abi.encodeCall(PolypadSessionKeyModuleV3.executeVia4337, (w, k, USDG, 0, data, EnumOperationV3.Call));
        op.callData = abi.encodeCall(PolypadAgent4337ModuleV3.executeUserOp, (v3, 0, inner, 0));
        op.signature = abi.encodePacked(uint48(0), uint48(0));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, PolypadAgent4337ModuleV3(payable(m4337)).getOperationHash(op));
        op.signature = abi.encodePacked(uint48(0), uint48(0), r, s, v);
    }
}
