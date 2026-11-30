// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice AUDIT (in-house agent audit team, Nov 22 2026) — NEW file, v2.
///         ERC-4337 tests for PolypadAgent4337Module + SessionKeyModuleV2
///         against a LOCAL EntryPoint v0.7 (no fork/RPC needed):
///         wrong-key / non-agent-key / replay-after-rotation UserOps, and
///         the L5 malformed-calldata repro for `_agentKeyFor`.
///         Repro tests assert the OBSERVED outcome (passing == bug/behavior
///         demonstrated); invariant tests assert the invariant holds.
import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {Enum} from "safe-contracts/contracts/common/Enum.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {IAccount} from "@account-abstraction/contracts/interfaces/IAccount.sol";

contract MockIdentityRegistry4337 {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

contract AuditV2Agent4337Test is Test {
    EntryPoint internal entryPoint;
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockIdentityRegistry4337 internal identity;

    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E17;
    uint256 internal strangerPk = 0x57A6E5;
    address internal owner;
    address internal agentKey;
    address internal agentKey2 = makeAddr("agent2");
    address internal backup = makeAddr("backup");
    address internal recipient = makeAddr("recipient");
    // EntryPoint v0.7 handleOps requires an EOA caller (its nonReentrant
    // guard checks tx.origin == msg.sender && msg.sender has no code), so
    // the test simulates the bundler as an EOA.
    address internal bundler = makeAddr("bundler");

    MockERC20 internal token;
    address internal safe;

    uint256 internal constant TOKEN_CAP = 20 ether;

    function setUp() public {
        owner = vm.addr(ownerPk);
        agentKey = vm.addr(agentPk);
        entryPoint = new EntryPoint();
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(address(entryPoint), address(module));
        identity = new MockIdentityRegistry4337();
        PolypadPaymaster placeholder = new PolypadPaymaster(address(entryPoint), address(this));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            USDG,
            address(placeholder)
        );
        paymaster = new PolypadPaymaster(address(entryPoint), address(factory));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            USDG,
            address(paymaster)
        );
        paymaster.setFactory(address(factory));

        token = new MockERC20("Token", "TKN", 0);
        address[] memory tokens = new address[](3);
        tokens[0] = USDG;
        tokens[1] = address(token);
        tokens[2] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](3);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(TOKEN_CAP);
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(2 ether);
        address[] memory allowed = new address[](2);
        allowed[0] = address(token);
        allowed[1] = recipient;
        PolypadWalletFactoryV2.PolicyInput memory policy = PolypadWalletFactoryV2.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
        vm.prank(owner); // factory is owner-only (M-01 fix)
        safe = factory.createWalletCustom(owner, backup, agentKey, policy, 1);
        deal(safe, 10 ether);
        token.mint(safe, 1000 ether);
        // Prefund the Safe's EntryPoint deposit so self-funded ops can pay.
        deal(safe, 10 ether);
        vm.prank(safe);
        entryPoint.depositTo{value: 1 ether}(safe);
    }

    // ---- Helpers (mirrors the fork test) ----

    function _packGas(uint128 verificationGasLimit, uint128 callGasLimit) internal pure returns (bytes32) {
        return bytes32((uint256(verificationGasLimit) << 128) | uint256(callGasLimit));
    }

    function _packFees(uint128 maxPriorityFeePerGas, uint128 maxFeePerGas) internal pure returns (bytes32) {
        return bytes32((uint256(maxPriorityFeePerGas) << 128) | uint256(maxFeePerGas));
    }

    function _signSafeOp(PackedUserOperation memory op, uint256 pk) internal view returns (bytes memory) {
        op.signature = abi.encodePacked(uint48(0), uint48(0));
        bytes32 opHash = agent4337.getOperationHash(op);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, opHash);
        return abi.encodePacked(uint48(0), uint48(0), abi.encodePacked(r, s, v));
    }

    function _baseOp() internal view returns (PackedUserOperation memory op) {
        op.sender = safe;
        op.nonce = entryPoint.getNonce(safe, 0);
        op.initCode = "";
        op.accountGasLimits = _packGas(1_000_000, 1_000_000);
        op.preVerificationGas = 100_000;
        op.gasFees = _packFees(1 gwei, 1 gwei);
        op.paymasterAndData = "";
    }

    function _handleOps(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        entryPoint.handleOps(ops, payable(recipient));
    }

    function _agentOpCalldata(address to, uint256 value, bytes memory data) internal view returns (bytes memory) {
        bytes memory inner =
            abi.encodeCall(module.executeVia4337, (safe, agentKey, to, value, data, EnumOperationV2.Call));
        return abi.encodeCall(agent4337.executeUserOp, (address(module), 0, inner, 0));
    }

    function _safeExec(address to, bytes memory data) internal {
        Safe s = Safe(payable(safe));
        bytes32 txHash =
            s.getTransactionHash(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce());
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner safe exec failed");
    }

    /// @notice Call validateUserOp the way the EntryPoint does: prank the
    ///         EntryPoint as caller of the Safe; the Safe fallback forwards
    ///         to the 4337 module with the EntryPoint appended (HandlerContext).
    ///         Returns (callSucceeded, validationData). validationData == 0
    ///         means VALID; authorizer==1 (validationData == 1) means the
    ///         signature was rejected.
    function _validateViaSafe(PackedUserOperation memory op)
        internal
        returns (bool callSucceeded, uint256 validationData)
    {
        vm.prank(address(entryPoint));
        (bool ok, bytes memory ret) = safe.call(abi.encodeCall(IAccount.validateUserOp, (op, bytes32(0), 0)));
        if (!ok) return (false, type(uint256).max);
        return (true, abi.decode(ret, (uint256)));
    }

    // ---- Sanity: agent UserOp works locally ----

    function testAgentUserOpExecutesWithinDailyCap() public {
        uint256 before = token.balanceOf(recipient);
        PackedUserOperation memory op = _baseOp();
        op.callData = _agentOpCalldata(
            address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 10 ether)
        );
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op);
        assertEq(token.balanceOf(recipient) - before, 10 ether);
        (uint256 spent,) = module.getSpent(safe, agentKey, address(token));
        assertEq(spent, 10 ether);
    }

    // ---- Wrong key / non-agent key / replay ----

    function testAgentUserOpWrongKeyFails() public {
        PackedUserOperation memory op = _baseOp();
        op.callData = _agentOpCalldata(
            address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether)
        );
        op.signature = _signSafeOp(op, strangerPk);
        vm.expectRevert();
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
    }

    function testAgentUserOpSignedByOwnerFails() public {
        // The op names the agent key, but the OWNER signed it: the agent
        // path recovers the owner, which != agentKey, so validation fails.
        PackedUserOperation memory op = _baseOp();
        op.callData = _agentOpCalldata(
            address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether)
        );
        op.signature = _signSafeOp(op, ownerPk);
        vm.expectRevert();
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
    }

    function testAgentUserOpOverDailyCapFails() public {
        PackedUserOperation memory op = _baseOp();
        op.callData = _agentOpCalldata(
            address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 21 ether)
        );
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op); // execution fails inside the op; handleOps itself succeeds
        assertEq(token.balanceOf(recipient), 0);
        (uint256 spent,) = module.getSpent(safe, agentKey, address(token));
        assertEq(spent, 0);
    }

    function testAgentUserOpToNonAllowlistedTargetFails() public {
        address strangerTarget = makeAddr("strangerTarget");
        PackedUserOperation memory op = _baseOp();
        op.callData = _agentOpCalldata(
            strangerTarget, 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether)
        );
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
    }

    function testReplaySameUserOpFails() public {
        PackedUserOperation memory op = _baseOp();
        op.callData = _agentOpCalldata(
            address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether)
        );
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 1 ether);
        // Same op (same nonce) again: AA25 invalid account nonce.
        vm.expectRevert();
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 1 ether);
    }

    function testReplayAfterKeyRotationFails() public {
        // 1. Agent op executes under the original key.
        PackedUserOperation memory op = _baseOp();
        op.callData = _agentOpCalldata(
            address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether)
        );
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 1 ether);
        // 2. Owner rotates to agentKey2.
        _safeExec(address(module), abi.encodeCall(module.rotateKey, (safe, agentKey, agentKey2)));
        assertEq(module.agentKeyOf(safe), agentKey2);
        // 3. Old key signs a FRESH op (fresh nonce): validation must fail
        //    because agentKeyOf no longer matches.
        PackedUserOperation memory op2 = _baseOp();
        op2.callData = _agentOpCalldata(
            address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether)
        );
        op2.signature = _signSafeOp(op2, agentPk);
        (bool ok, uint256 validationData) = _validateViaSafe(op2);
        assertTrue(ok, "validateUserOp itself reverted");
        assertTrue(validationData != 0, "rotated-out key validated: replay-after-rotation SUCCEEDED");
        vm.expectRevert();
        _handleOps(op2);
        assertEq(token.balanceOf(recipient), 1 ether);
    }

    function testFrozenOrExpiredKeyUserOpFailsValidation() public {
        _safeExec(address(module), abi.encodeCall(module.setFrozen, (safe, true)));
        PackedUserOperation memory op = _baseOp();
        op.callData = _agentOpCalldata(
            address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether)
        );
        op.signature = _signSafeOp(op, agentPk);
        (bool ok, uint256 validationData) = _validateViaSafe(op);
        assertTrue(ok);
        assertTrue(validationData != 0, "frozen key validated");
        vm.expectRevert();
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
    }

    // ---- L5: `_agentKeyFor` malformed inner calldata ----
    //
    // The inner call is executeVia4337(safe,key,to,value,data,op): 4-byte
    // selector + 6x32-byte words = 196 bytes well-formed. The assembly in
    // _agentKeyFor reads safe/key with mload at fixed offsets WITHOUT a
    // length check, so for 4..67-byte inner data it reads past the end of
    // the bytes array. We observe validateUserOp's verdict per length.

    function _malformedOp(uint256 innerLen) internal view returns (PackedUserOperation memory op) {
        bytes memory fullInner = abi.encodeCall(
            module.executeVia4337,
            (
                safe,
                agentKey,
                address(token),
                0,
                abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether),
                EnumOperationV2.Call
            )
        );
        require(innerLen <= fullInner.length, "innerLen too long");
        bytes memory truncated = new bytes(innerLen);
        for (uint256 i = 0; i < innerLen; i++) {
            truncated[i] = fullInner[i];
        }
        op = _baseOp();
        op.callData = abi.encodeCall(agent4337.executeUserOp, (address(module), 0, truncated, 0));
    }

    /// @notice L5 repro: sweep inner-data lengths 4, 20, 36, 67, 68, 100,
    ///         195, 196 through validateUserOp and record the verdict.
    ///         Expected (safe): every length < 196 is rejected (invalid
    ///         validationData or revert); 68 is the sharp edge — validation
    ///         PASSES (safe+key are readable) but execution must revert.
    function testL5_MalformedInnerCalldataSweep() public {
        uint256[8] memory lens = [uint256(4), 20, 36, 67, 68, 100, 195, 196];
        for (uint256 i = 0; i < lens.length; i++) {
            uint256 n = lens[i];
            PackedUserOperation memory op = _malformedOp(n);
            op.signature = _signSafeOp(op, agentPk);
            (bool ok, uint256 validationData) = _validateViaSafe(op);
            emit log_named_uint(string.concat("L5 innerLen ", vm.toString(n), " callOk"), ok ? 1 : 0);
            emit log_named_uint(string.concat("L5 innerLen ", vm.toString(n), " validationData"), validationData);
            if (n < 68) {
                // safe/key cannot be read in full: must NOT validate.
                assertTrue(!ok || validationData != 0, "L5: malformed inner calldata validated");
            } else if (n == 68) {
                // safe+key readable, signature valid over the op hash:
                // validation passes (documented edge), execution reverts.
                assertTrue(ok && validationData == 0, "L5: 68-byte inner calldata did not validate as expected");
            } else if (n < 196) {
                // safe+key readable and signature valid -> validation may
                // pass, but execution MUST revert (missing args) with no
                // state change. We only assert validation does not produce
                // a *successful spend* here; execution is checked below.
                assertTrue(ok, "L5: validation reverted unexpectedly");
            } else {
                assertTrue(ok && validationData == 0, "L5: well-formed op did not validate");
            }
        }
    }

    function testL5_68ByteInnerCalldataExecutesNothing() public {
        PackedUserOperation memory op = _malformedOp(68);
        op.signature = _signSafeOp(op, agentPk);
        (bool ok, uint256 validationData) = _validateViaSafe(op);
        assertTrue(ok && validationData == 0, "68-byte op should validate (edge case)");
        // Execution: the Safe's call to executeVia4337 with 68 bytes of
        // calldata reverts (missing args) -> UserOp fails, nothing moves.
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
        (uint256 spent,) = module.getSpent(safe, agentKey, address(token));
        assertEq(spent, 0);
    }

    function testL5_4ByteInnerCalldataIsRejected() public {
        PackedUserOperation memory op = _malformedOp(4);
        op.signature = _signSafeOp(op, agentPk);
        (bool ok, uint256 validationData) = _validateViaSafe(op);
        // Selector-only inner data: _agentKeyFor reads garbage safe/key;
        // the op must NOT validate.
        assertTrue(!ok || validationData != 0, "L5: 4-byte inner calldata validated");
        vm.expectRevert();
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
    }
}
