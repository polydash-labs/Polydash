// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice AUDIT (in-house agent audit team, Nov 22 2026) — NEW file, v2.
///         Paymaster cap tests for PolypadPaymaster against a LOCAL
///         EntryPoint v0.7. Focus: the validate-vs-postOp path.
///         EntryPoint v0.7 validates ALL UserOps in a bundle FIRST
///         (_iterateValidationPhase), then executes them one by one with
///         postOp in between. FIX (Nov 22, M-02): validatePaymasterUserOp
///         RESERVES maxCost in spentDaily/spentGlobalDaily, and postOp
///         settles the reservation against the actual cost — so a bundle
///         whose cumulative reservations would breach a cap fails
///         validation and the whole bundle reverts. The repro tests below
///         now assert the FIXED behavior (bundle reverts, caps hold).
///         Control tests assert the invariant where it holds.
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

contract MockIdentityRegistryPM2 {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

contract AuditV2PaymasterBundleTest is Test {
    EntryPoint internal entryPoint;
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockIdentityRegistryPM2 internal identity;

    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E17;
    address internal owner;
    address internal agentKey;
    address internal backup = makeAddr("backup");
    address internal recipient = makeAddr("recipient");
    // EntryPoint v0.7 handleOps requires an EOA caller (its nonReentrant
    // guard checks tx.origin == msg.sender && msg.sender has no code), so
    // the test simulates the bundler as an EOA.
    address internal bundler = makeAddr("bundler");

    MockERC20 internal token;

    function setUp() public {
        owner = vm.addr(ownerPk);
        agentKey = vm.addr(agentPk);
        entryPoint = new EntryPoint();
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(address(entryPoint), address(module));
        identity = new MockIdentityRegistryPM2();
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
        // Fund + activate the paymaster (0.01 ETH deposit, as recommended).
        deal(address(paymaster), 0.01 ether);
        paymaster.depositToEntryPoint(0.01 ether);
        paymaster.setActive(true);
    }

    // ---- Helpers ----

    function _createWallet(uint256 saltNonce) internal returns (address safe) {
        address[] memory tokens = new address[](3);
        tokens[0] = USDG;
        tokens[1] = address(token);
        tokens[2] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](3);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(20 ether);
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
        safe = factory.createWalletCustom(owner, backup, agentKey, policy, saltNonce);
        deal(safe, 10 ether);
        token.mint(safe, 1000 ether);
    }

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

    /// @notice A sponsored agent UserOp: token transfer of 1 ether via the
    ///         session-key module. Gas limits are tuned so maxCost is just
    ///         under the per-wallet cap (0.0005 ETH) while actual cost is a
    ///         large fraction of it. The paymaster validation gas is 80k
    ///         (not 50k): the M-02 fix makes validation WRITE (two
    ///         maxCost reservations, ~44k gas cold on first touch), so a
    ///         50k validation budget runs out of gas (AA33) — see the
    ///         paymaster docs. maxCost is 0.00048 ETH.
    function _sponsoredAgentOp(address safe, uint256 nonce) internal view returns (PackedUserOperation memory op) {
        op.sender = safe;
        op.nonce = nonce;
        op.initCode = "";
        op.accountGasLimits = _packGas(150_000, 150_000);
        op.preVerificationGas = 50_000;
        op.gasFees = _packFees(1 gwei, 1 gwei);
        // v0.7 paymasterAndData: paymaster + validation gas + postOp gas.
        op.paymasterAndData = abi.encodePacked(address(paymaster), uint128(80_000), uint128(50_000));
        bytes memory inner = abi.encodeCall(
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
        op.callData = abi.encodeCall(agent4337.executeUserOp, (address(module), 0, inner, 0));
        op.signature = _signSafeOp(op, agentPk);
    }

    function _handleOps(PackedUserOperation[] memory ops) internal {
        vm.prank(bundler, bundler);
        entryPoint.handleOps(ops, payable(recipient));
    }

    function _day() internal view returns (uint256) {
        return block.timestamp / 1 days;
    }

    // ---- Controls: the invariant holds for a single op / across bundles ----

    function testSingleSponsoredOpWithinCaps() public {
        address safe = _createWallet(1);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = _sponsoredAgentOp(safe, entryPoint.getNonce(safe, 0));
        uint256 before = token.balanceOf(recipient);
        _handleOps(ops);
        assertEq(token.balanceOf(recipient) - before, 1 ether);
        uint256 spent = paymaster.spentDaily(safe, _day());
        assertGt(spent, 0, "postOp charged nothing (check gas price setup)");
        assertLe(spent, paymaster.perWalletDailyCap());
        assertLe(paymaster.spentGlobalDaily(_day()), paymaster.globalDailyCap());
        emit log_named_uint("single-op actualGasCost (wei)", spent);
    }

    /// @notice Control: two sponsored ops in SEPARATE bundles. The second
    ///         bundle's validation sees the first bundle's postOp charge, so
    ///         a second op whose maxCost would breach the cap is REJECTED
    ///         (whole bundle reverts). This is the behavior the intra-bundle
    ///         case fails to reproduce.
    function testSequentialBundlesEnforceCap() public {
        address safe = _createWallet(1);
        // Op 1: succeeds, charges actual cost.
        PackedUserOperation[] memory ops1 = new PackedUserOperation[](1);
        ops1[0] = _sponsoredAgentOp(safe, entryPoint.getNonce(safe, 0));
        _handleOps(ops1);
        uint256 spentAfter1 = paymaster.spentDaily(safe, _day());
        assertGt(spentAfter1, 0);
        // Op 2 in a NEW bundle: validate sees spentAfter1 + maxCost
        // (0.00048) > 0.0005 cap, so it must revert.
        PackedUserOperation[] memory ops2 = new PackedUserOperation[](1);
        ops2[0] = _sponsoredAgentOp(safe, entryPoint.getNonce(safe, 0));
        vm.expectRevert();
        _handleOps(ops2);
        assertEq(paymaster.spentDaily(safe, _day()), spentAfter1, "failed bundle changed spend");
    }

    // ---- REPRO (now FIXED): intra-bundle race can no longer breach the per-wallet cap ----

    /// @notice FIXED M-02 (per-wallet cap): probe the per-op ACTUAL cost
    ///         with a 2-wallet bundle (a 2-op bundle from ONE wallet would
    ///         now fail validation: 2 x maxCost 0.00045 > 0.0005 cap — that
    ///         IS the fix working), warp to a fresh day, then submit k ops
    ///         from ONE wallet in a SINGLE bundle, where k is chosen so the
    ///         SUM of actual costs exceeds the per-wallet cap while EACH
    ///         op's maxCost is under it. The bundle must REVERT at
    ///         validation (cumulative reservations cross the cap) and no
    ///         op executes, so spent stays 0 and the cap holds.
    function testRepro_PerWalletCapBreachedInOneBundle() public {
        // 1. Probe: 2-op bundle from TWO wallets; per-op actual cost
        //    inside a bundle is what the attack will pay.
        PackedUserOperation[] memory pOps = new PackedUserOperation[](2);
        address[] memory probeWallets = new address[](2);
        for (uint256 i = 0; i < 2; i++) {
            probeWallets[i] = _createWallet(900 + i);
            pOps[i] = _sponsoredAgentOp(probeWallets[i], entryPoint.getNonce(probeWallets[i], 0));
        }
        _handleOps(pOps);
        uint256 actualPerOp = paymaster.spentGlobalDaily(_day()) / 2;
        assertGt(actualPerOp, 0);
        emit log_named_uint("probe actualGasCost per op in bundle (wei)", actualPerOp);
        emit log_named_uint("perWalletDailyCap (wei)", paymaster.perWalletDailyCap());

        // 2. Fresh day so the probe spend does not pollute the test.
        vm.warp(block.timestamp + 1 days);

        // 3. Attack bundle: k ops from one wallet, k = cap/perOp + 2.
        //    Salt 902: the probe already used 900 and 901.
        address safe = _createWallet(902);
        uint256 cap = paymaster.perWalletDailyCap();
        uint256 k = cap / actualPerOp + 2;
        assertLe(k, 12, "probe implies too many ops; retune gas limits");
        PackedUserOperation[] memory ops = new PackedUserOperation[](k);
        uint256 nonce = entryPoint.getNonce(safe, 0);
        for (uint256 i = 0; i < k; i++) {
            ops[i] = _sponsoredAgentOp(safe, nonce + i);
        }
        uint256 recipientBefore = token.balanceOf(recipient);
        vm.expectRevert(); // M-02 fix: validation fails once reservations cross the cap
        _handleOps(ops);
        assertEq(token.balanceOf(recipient), recipientBefore, "FIX FAILED: ops executed past the cap");
        uint256 spent = paymaster.spentDaily(safe, _day());
        emit log_named_uint("ops in bundle", k);
        emit log_named_uint("total spent after bundle (wei)", spent);
        assertEq(spent, 0, "FIX FAILED: reverted bundle left a reservation behind");
        assertLe(spent, cap, "FIX FAILED: per-wallet cap breached in one bundle");
    }

    // ---- REPRO (now FIXED): intra-bundle race can no longer breach the GLOBAL cap ----

    /// @notice FIXED M-02 (global cap): N different wallets, one sponsored
    ///         op each, all in ONE bundle. Every wallet stays under its own
    ///         per-wallet cap, but the SUM exceeds the global daily cap.
    ///         The per-op cost is probed with a 3-wallet bundle first,
    ///         because ops inside a bundle run cheaper than a lone op.
    ///         The attack bundle must REVERT at validation (cumulative
    ///         reservations cross the global cap) and no op executes.
    function testRepro_GlobalCapBreachedInOneBundle() public {
        // 1. Probe: 3-wallet bundle, measure per-op actual cost in-bundle.
        uint256 probeN = 3;
        PackedUserOperation[] memory pOps = new PackedUserOperation[](probeN);
        for (uint256 i = 0; i < probeN; i++) {
            address w = _createWallet(910 + i);
            pOps[i] = _sponsoredAgentOp(w, entryPoint.getNonce(w, 0));
        }
        _handleOps(pOps);
        uint256 actualPerOp = paymaster.spentGlobalDaily(_day()) / probeN;
        assertGt(actualPerOp, 0);
        emit log_named_uint("probe actualGasCost per op in bundle (wei)", actualPerOp);

        // 2. Fresh day.
        vm.warp(block.timestamp + 1 days);

        // 3. N wallets x 1 op each in one bundle.
        uint256 globalCap = paymaster.globalDailyCap();
        uint256 n = globalCap / actualPerOp + 2;
        assertLe(n, 14, "probe implies too many wallets; retune gas limits");
        PackedUserOperation[] memory ops = new PackedUserOperation[](n);
        address[] memory wallets = new address[](n);
        for (uint256 i = 0; i < n; i++) {
            wallets[i] = _createWallet(920 + i);
            ops[i] = _sponsoredAgentOp(wallets[i], entryPoint.getNonce(wallets[i], 0));
        }
        vm.expectRevert(); // M-02 fix: validation fails once reservations cross the global cap
        _handleOps(ops);
        uint256 globalSpent = paymaster.spentGlobalDaily(_day());
        emit log_named_uint("wallets/ops in bundle", n);
        emit log_named_uint("global spent after bundle (wei)", globalSpent);
        // Nothing executed and no reservation survived the revert.
        assertEq(globalSpent, 0, "FIX FAILED: reverted bundle left global spend behind");
        for (uint256 i = 0; i < n; i++) {
            assertEq(
                paymaster.spentDaily(wallets[i], _day()), 0, "FIX FAILED: reverted bundle left wallet spend behind"
            );
        }
        assertLe(globalSpent, globalCap, "FIX FAILED: global cap breached in one bundle");
    }

    // ---- Day rollover (holds) ----

    function testCapsResetNextDay() public {
        address safe = _createWallet(1);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = _sponsoredAgentOp(safe, entryPoint.getNonce(safe, 0));
        _handleOps(ops);
        assertGt(paymaster.spentDaily(safe, _day()), 0);
        vm.warp(block.timestamp + 1 days);
        assertEq(paymaster.spentDaily(safe, _day()), 0);
        assertEq(paymaster.spentGlobalDaily(_day()), 0);
    }
}
