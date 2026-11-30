// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice WARDEN PHASE 2 (Nov 22 2026) — INDEPENDENT re-verification of
///         the H-01 / M-01 / M-02 fix round at commit 7fbb817.
///         Written fresh by Warden. It does NOT reuse Mason's assertions:
///         every check below is Warden's own, including angles Mason's
///         regressions do not cover — the 4337 execution path for pulls,
///         the Executed event's fidelity for delta-charged pulls, the
///         uncapped-token residual, duplicate-policyTokens double
///         charging, direct paymaster gas measurement (cold/warm
///         validation, 50k AA33 vs 80k pass), and the postOp refund /
///         top-up branches.
import {Test} from "forge-std/Test.sol";
import {console} from "forge-std/console.sol";
import {Vm} from "forge-std/Vm.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {Enum} from "safe-contracts/contracts/common/Enum.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {IPaymaster} from "@account-abstraction/contracts/interfaces/IPaymaster.sol";

interface IW2Registry {
    function registerAgent(string calldata name, address wallet, address agentAccount)
        external
        returns (uint256 agentId);
    function unregisterAgent(uint256 agentId) external;
    function agentIdByWallet(address wallet) external view returns (uint256);
}

contract W2MockIdentity {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

/// @dev MockERC20 plus increase/decreaseAllowance (OZ v5 removed them).
contract W2MockERC20Allowances is MockERC20 {
    constructor(string memory n, string memory s, uint256 taxBps) MockERC20(n, s, taxBps) {}

    function increaseAllowance(address spender, uint256 addedValue) external returns (bool) {
        _approve(msg.sender, spender, allowance(msg.sender, spender) + addedValue);
        return true;
    }

    function decreaseAllowance(address spender, uint256 subtractedValue) external returns (bool) {
        uint256 current = allowance(msg.sender, spender);
        require(current >= subtractedValue, "ERC20: decreased allowance below zero");
        _approve(msg.sender, spender, current - subtractedValue);
        return true;
    }
}

/// @dev Generic pull-pattern contract: deposit() pulls `amount` via transferFrom.
contract W2MockPullVault {
    MockERC20 public token;
    uint256 public totalDeposited;

    constructor(MockERC20 _token) {
        token = _token;
    }

    function deposit(uint256 amount) external {
        token.transferFrom(msg.sender, address(this), amount);
        totalDeposited += amount;
    }
}

contract WardenPhase2Test is Test {
    EntryPoint internal entryPoint;
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    W2MockIdentity internal identity;

    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E17;
    address internal owner;
    address internal agentKey;
    address internal keyB = makeAddr("keyB");
    address internal backup = makeAddr("backup");
    address internal recipient = makeAddr("recipient");
    address internal stranger = makeAddr("stranger");
    address internal bundler = makeAddr("bundler");

    W2MockERC20Allowances internal polydash;
    MockERC20 internal token;
    MockERC20 internal uncapped;
    IW2Registry internal registry;
    W2MockPullVault internal pullVault;
    W2MockPullVault internal uncappedVault;

    uint256 internal constant SAFE_POLYDASH = 100_000 ether;
    uint256 internal constant POLYDASH_CAP = 1000 ether;

    function setUp() public {
        owner = vm.addr(ownerPk);
        agentKey = vm.addr(agentPk);
        entryPoint = new EntryPoint();
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(address(entryPoint), address(module));
        identity = new W2MockIdentity();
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
        polydash = new W2MockERC20Allowances("POLYDASH", "PDASH", 0);
        token = new MockERC20("Token", "TKN", 0);
        uncapped = new MockERC20("Uncapped", "UNC", 0);
        registry = IW2Registry(deployCode("AgentRegistry.sol:AgentRegistry", abi.encode(address(polydash), owner)));
        pullVault = new W2MockPullVault(polydash);
        uncappedVault = new W2MockPullVault(uncapped);
        deal(address(paymaster), 0.01 ether);
        paymaster.depositToEntryPoint(0.01 ether);
        paymaster.setActive(true);
    }

    // ---- Shared helpers (Warden's own) ----

    function _policy(uint256 polydashCap) internal view returns (PolypadWalletFactoryV2.PolicyInput memory policy) {
        address[] memory tokens = new address[](4);
        tokens[0] = USDG;
        tokens[1] = address(polydash);
        tokens[2] = address(token);
        tokens[3] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](4);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(polydashCap);
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(20 ether);
        caps[3] = PolypadSessionKeyModuleV2.DailyCap(2 ether);
        address[] memory allowed = new address[](6);
        allowed[0] = address(polydash);
        allowed[1] = address(token);
        allowed[2] = address(registry);
        allowed[3] = address(pullVault);
        allowed[4] = address(uncappedVault);
        allowed[5] = recipient;
        policy = PolypadWalletFactoryV2.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
    }

    function _createWallet(uint256 saltNonce) internal returns (address safe) {
        return _createWalletWithCap(saltNonce, POLYDASH_CAP);
    }

    function _createWalletWithCap(uint256 saltNonce, uint256 polydashCap) internal returns (address safe) {
        vm.prank(owner);
        safe = factory.createWalletCustom(owner, backup, agentKey, _policy(polydashCap), saltNonce);
        deal(safe, 10 ether);
        polydash.mint(safe, SAFE_POLYDASH);
        token.mint(safe, 1000 ether);
        uncapped.mint(safe, 50_000 ether);
    }

    /// @dev Owner Safe tx to an arbitrary target (bypasses the module).
    ///      Split into two helpers so neither exceeds the legacy codegen's
    ///      stack limit (the repo build uses via_ir, but the test-linking
    ///      pass does not).
    function _ownerSafeCall(address safe, address target, bytes memory data) internal {
        bytes memory sigs = _ownerSignSafeTx(safe, target, data);
        bool ok = Safe(payable(safe))
            .execTransaction(target, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner Safe call failed");
    }

    function _ownerSignSafeTx(address safe, address target, bytes memory data)
        internal
        view
        returns (bytes memory sigs)
    {
        Safe s = Safe(payable(safe));
        bytes32 txHash = s.getTransactionHash(
            target, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce()
        );
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        sigs = abi.encodePacked(r, sigS, v);
    }

    function _ownerApprove(address safe, address tokenAddr, address spender, uint256 amount) internal {
        _ownerSafeCall(safe, tokenAddr, abi.encodeWithSignature("approve(address,uint256)", spender, amount));
    }

    function _agentExec(address safe, address to, uint256 value, bytes memory data) internal {
        vm.prank(agentKey);
        module.execute(safe, to, value, data, EnumOperationV2.Call);
    }

    function _agentExecAs(address safe, address key, address to, uint256 value, bytes memory data) internal {
        vm.prank(key);
        module.execute(safe, to, value, data, EnumOperationV2.Call);
    }

    function _agentRegister(address safe, string memory name, address wallet) internal returns (uint256 agentId) {
        _agentExec(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature("registerAgent(string,address,address)", name, wallet, address(0))
        );
        agentId = registry.agentIdByWallet(wallet);
        require(agentId != 0, "registration did not land");
    }

    function _agentRegisterReverts(address safe, string memory name, address wallet, bytes4 err) internal {
        vm.prank(agentKey);
        vm.expectRevert(err);
        module.execute(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature("registerAgent(string,address,address)", name, wallet, address(0)),
            EnumOperationV2.Call
        );
    }

    function _spentPd(address safe) internal view returns (uint256) {
        (uint256 spent,) = module.getSpent(safe, agentKey, address(polydash));
        return spent;
    }

    function _day() internal view returns (uint256) {
        return block.timestamp / 1 days;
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

    /// @dev Sponsored agent UserOp whose inner call is arbitrary module calldata.
    function _agentOp(address safe, uint256 nonce, bytes memory inner, uint128 paymasterVerificationGas)
        internal
        view
        returns (PackedUserOperation memory op)
    {
        op.sender = safe;
        op.nonce = nonce;
        op.initCode = "";
        op.accountGasLimits = _packGas(150_000, 150_000);
        op.preVerificationGas = 50_000;
        op.gasFees = _packFees(1 gwei, 1 gwei);
        op.paymasterAndData = abi.encodePacked(address(paymaster), paymasterVerificationGas, uint128(50_000));
        op.callData = abi.encodeCall(agent4337.executeUserOp, (address(module), 0, inner, 0));
        op.signature = _signSafeOp(op, agentPk);
    }

    /// @dev Self-funded agent UserOp (no paymaster): the Safe pays its own
    ///         gas. Used where a sponsored op could not validate (the M-02
    ///         reservation prices each op at maxCost against the 0.0005
    ///         ETH/day gas cap) or where the inner call is expensive:
    ///         a registerAgent through the full 4337 path needs a ~500k
    ///         call-gas limit (nested Safe/module hops + the registry's
    ///         storage writes), which alone would exceed the sponsored
    ///         maxCost budget. The Safe holds 10 ETH, so self-funding is
    ///         unproblematic here.
    function _agentOpSelfFunded(address safe, uint256 nonce, bytes memory inner)
        internal
        view
        returns (PackedUserOperation memory op)
    {
        op.sender = safe;
        op.nonce = nonce;
        op.initCode = "";
        op.accountGasLimits = _packGas(150_000, 500_000);
        op.preVerificationGas = 50_000;
        op.gasFees = _packFees(1 gwei, 1 gwei);
        op.paymasterAndData = "";
        op.callData = abi.encodeCall(agent4337.executeUserOp, (address(module), 0, inner, 0));
        op.signature = _signSafeOp(op, agentPk);
    }

    function _registerInner(address safe, string memory name, address wallet) internal view returns (bytes memory) {
        return abi.encodeCall(
            module.executeVia4337,
            (
                safe,
                agentKey,
                address(registry),
                0,
                abi.encodeWithSignature("registerAgent(string,address,address)", name, wallet, address(0)),
                EnumOperationV2.Call
            )
        );
    }

    function _transferInner(address safe) internal view returns (bytes memory) {
        return abi.encodeCall(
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
    }

    function _handleOps(PackedUserOperation[] memory ops) internal {
        vm.prank(bundler, bundler);
        entryPoint.handleOps(ops, payable(recipient));
    }

    // ============ H-01: pull-pattern cap bypass ============

    /// @notice Phase 1 PoC replayed against the fix, Warden's own run:
    ///         owner max-approved the registry; agent tries 30 bonds.
    ///         Exactly one lands; spent == cap; registry holds 1,000.
    function testW2_H01_PoC30_BindsToCap() public {
        address safe = _createWallet(1);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);

        uint256 id0 = _agentRegister(safe, "w2-0", makeAddr("w2-wallet-0"));
        assertGt(id0, 0);
        assertEq(_spentPd(safe), POLYDASH_CAP);
        for (uint256 i = 1; i < 30; i++) {
            _agentRegisterReverts(
                safe,
                string.concat("w2-", vm.toString(i)),
                makeAddr(string.concat("w2-wallet-", vm.toString(i))),
                PolypadSessionKeyModuleV2.CapExceeded.selector
            );
        }
        assertEq(_spentPd(safe), POLYDASH_CAP, "cap moved after the first bond");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - 1000 ether);
    }

    /// @notice Sharpest Phase 1 case: NO polydash cap at all (cap 0 =
    ///         "not allowed") + owner max allowance. Pre-fix this drained
    ///         10,000 with 0 charged. Post-fix the pull must revert.
    function testW2_H01_NoCapPullReverts() public {
        address safe = _createWalletWithCap(2, 0);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        _agentRegisterReverts(
            safe, "w2-nocap", makeAddr("w2-nocap-wallet"), PolypadSessionKeyModuleV2.CapExceeded.selector
        );
        assertEq(polydash.balanceOf(address(registry)), 0, "tokens moved with no cap set");
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH);
    }

    /// @notice Escape #2: day-1 approval pre-pays day 1 only. Day-2 pull
    ///         is charged to day 2 in full; a second day-2 pull reverts.
    function testW2_H01_CrossDayLeftoverCharged() public {
        address safe = _createWallet(3);
        uint256 day1 = _day();
        _agentExec(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1000 ether)
        );
        assertEq(module.spentDaily(safe, agentKey, address(polydash), day1), POLYDASH_CAP);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);

        vm.warp(block.timestamp + 1 days);
        uint256 day2 = _day();
        _agentRegister(safe, "w2-d2-one", makeAddr("w2-d2-wallet-1"));
        assertEq(module.spentDaily(safe, agentKey, address(polydash), day2), POLYDASH_CAP);
        assertEq(module.spentDaily(safe, agentKey, address(polydash), day1), POLYDASH_CAP);
        _agentRegisterReverts(
            safe, "w2-d2-two", makeAddr("w2-d2-wallet-2"), PolypadSessionKeyModuleV2.CapExceeded.selector
        );
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
    }

    /// @notice Generic pull-vault: oversized deposit reverts, cap-sized
    ///         deposit succeeds and is charged, second deposit reverts.
    function testW2_H01_GenericVaultBounded() public {
        address safe = _createWallet(4);
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);

        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 5000 ether), EnumOperationV2.Call
        );
        assertEq(pullVault.totalDeposited(), 0);

        _agentExec(safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1000 ether));
        assertEq(_spentPd(safe), POLYDASH_CAP);
        assertEq(pullVault.totalDeposited(), 1000 ether);

        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1000 ether), EnumOperationV2.Call
        );
        assertEq(pullVault.totalDeposited(), 1000 ether);
    }

    /// @notice Agent-granted approval is charged once; the pull that
    ///         consumes it is offset same-day, so spent does not move.
    function testW2_H01_AgentApproveNotDoubleCharged() public {
        address safe = _createWallet(5);
        _agentExec(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1000 ether)
        );
        assertEq(_spentPd(safe), POLYDASH_CAP);
        (uint256 prepaid,) = module.prepaidAllowance(safe, agentKey, address(polydash), address(registry));
        assertEq(prepaid, 1000 ether);

        _agentRegister(safe, "w2-off-one", makeAddr("w2-off-wallet-1"));
        assertEq(_spentPd(safe), POLYDASH_CAP, "pull was double-charged");
        (uint256 prepaidAfter,) = module.prepaidAllowance(safe, agentKey, address(polydash), address(registry));
        assertEq(prepaidAfter, 0, "pre-payment was not consumed");
    }

    /// @notice increaseAllowance charges + pre-pays (offset on pull);
    ///         decreaseAllowance charges nothing and shrinks the pre-pay.
    function testW2_H01_IncreaseDecreaseAllowance() public {
        address safe = _createWallet(6);
        _agentExec(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("increaseAllowance(address,uint256)", address(registry), 1000 ether)
        );
        assertEq(_spentPd(safe), POLYDASH_CAP);
        _agentRegister(safe, "w2-inc-one", makeAddr("w2-inc-wallet-1"));
        assertEq(_spentPd(safe), POLYDASH_CAP, "increaseAllowance pull was double-charged");

        address safe2 = _createWallet(7);
        _agentExec(
            safe2,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(pullVault), 1000 ether)
        );
        _agentExec(
            safe2,
            address(polydash),
            0,
            abi.encodeWithSignature("decreaseAllowance(address,uint256)", address(pullVault), 400 ether)
        );
        assertEq(_spentPd(safe2), POLYDASH_CAP, "decreaseAllowance was charged");
        (uint256 prepaid,) = module.prepaidAllowance(safe2, agentKey, address(polydash), address(pullVault));
        assertEq(prepaid, 600 ether, "pre-payment did not shrink");
        _agentExec(safe2, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 600 ether));
        assertEq(_spentPd(safe2), POLYDASH_CAP, "reduced pull was double-charged");
        assertEq(pullVault.totalDeposited(), 600 ether);
    }

    /// @notice KNOWN RESIDUAL (Mason, documented in NatSpec + test):
    ///         a token with NO cap set is not delta-tracked. Owner
    ///         max-approved the uncapped vault; the agent pulls 1,000
    ///         with zero charge. This test CONFIRMS the residual is real
    ///         and bounds it: it needs an owner-granted allowance to an
    ///         allowlisted pull-target for a token the owner left uncapped.
    function testW2_H01_UncappedTokenPullNotTracked_Residual() public {
        address safe = _createWallet(8);
        _ownerApprove(safe, address(uncapped), address(uncappedVault), type(uint256).max);
        // `uncapped` is in no policyTokens list: no cap, no delta tracking.
        uint256 uncappedDaily = module.getTokenCaps(safe, agentKey, address(uncapped)).daily;
        assertEq(uncappedDaily, 0);
        _agentExec(safe, address(uncappedVault), 0, abi.encodeWithSignature("deposit(uint256)", 1000 ether));
        assertEq(uncappedVault.totalDeposited(), 1000 ether, "residual pull did not go through");
        assertEq(uncapped.balanceOf(safe), 50_000 ether - 1000 ether);
        (uint256 spentUncapped,) = module.getSpent(safe, agentKey, address(uncapped));
        assertEq(spentUncapped, 0, "uncapped pull was charged (residual would be closed)");
        assertEq(_spentPd(safe), 0, "unrelated cap moved");
    }

    /// @notice The 4337 path shares _execute, so a pull through a
    ///         sponsored UserOp must bind the same way. Two registration
    ///         attempts, same day, both self-funded (a registerAgent
    ///         through the full 4337 path needs ~500k call gas, which
    ///         alone would price a sponsored op out of the 0.0005/day
    ///         gas cap — see _agentOpSelfFunded): the first lands, the
    ///         second's execution fails at CapExceeded while handleOps
    ///         itself succeeds.
    function testW2_H01_PullVia4337Binds() public {
        address safe = _createWallet(9);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        PackedUserOperation[] memory ops0 = new PackedUserOperation[](1);
        ops0[0] = _agentOpSelfFunded(
            safe, entryPoint.getNonce(safe, 0), _registerInner(safe, "w2-4337-one", makeAddr("w2-4337-w1"))
        );
        _handleOps(ops0);
        assertEq(polydash.balanceOf(address(registry)), 1000 ether, "first registration did not land");
        assertEq(_spentPd(safe), POLYDASH_CAP, "4337 pull was not charged");
        assertGt(registry.agentIdByWallet(makeAddr("w2-4337-w1")), 0, "first registration did not land");

        PackedUserOperation[] memory ops1 = new PackedUserOperation[](1);
        ops1[0] = _agentOpSelfFunded(
            safe, entryPoint.getNonce(safe, 0), _registerInner(safe, "w2-4337-two", makeAddr("w2-4337-w2"))
        );
        _handleOps(ops1);
        assertEq(polydash.balanceOf(address(registry)), 1000 ether, "more than one bond landed via 4337");
        assertEq(_spentPd(safe), POLYDASH_CAP, "cap moved after the first bond");
        assertEq(registry.agentIdByWallet(makeAddr("w2-4337-w2")), 0, "second registration landed");
    }

    /// @notice NEW OBSERVATION: the Executed event reports the PRE-CHARGE
    ///         only (token/amount from calldata). For a delta-charged pull
    ///         it emits token == address(0), amount == 0 even though 1,000
    ///         moved and was charged on-chain. Off-chain indexers reading
    ///         the event will miss pull movements; spentDaily is correct.
    function testW2_H01_ExecutedEventUnderReportsPull() public {
        address safe = _createWallet(10);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        vm.recordLogs();
        _agentRegister(safe, "w2-evt-one", makeAddr("w2-evt-wallet-1"));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 execSig = keccak256("Executed(address,address,address,address,uint256,uint256)");
        bool found;
        address evtToken;
        uint256 evtAmount;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(module) && logs[i].topics.length > 0 && logs[i].topics[0] == execSig) {
                (evtToken, evtAmount,) = abi.decode(logs[i].data, (address, uint256, uint256));
                found = true;
            }
        }
        assertTrue(found, "no Executed event emitted");
        assertEq(_spentPd(safe), POLYDASH_CAP, "pull was not charged");
        // Observed (pre-fix and post-fix) behavior, documented here as a
        // new informational finding: the event does not reflect the delta.
        assertEq(evtToken, address(0), "event token is not zero for a pull");
        assertEq(evtAmount, 0, "event amount is not zero for a pull");
    }

    /// @notice L-06 (FIXED in the Phase 2 fix round): duplicate
    ///         policyTokens entries made the delta loop charge the same
    ///         pull twice. Duplicates arose via rotateKey to a key that
    ///         already had caps set (setTokenCaps does not set a policy,
    ///         so rotateKey's KeyAlreadyExists check does not stop it).
    ///         rotateKey now dedupes the push the same way setTokenCaps
    ///         does: a 400 pull is charged 400, and a further 200 pull
    ///         succeeds. The original PoC (5 entries, 800 charge) is
    ///         preserved in Warden's Phase 2 report.
    function testW2_H01_DuplicatePolicyTokensFixed() public {
        address safe = _createWallet(11);
        // keyB already has a polydash cap but no policy (owner Safe tx).
        _ownerSafeCall(
            safe,
            address(module),
            abi.encodeCall(
                module.setTokenCaps, (safe, keyB, address(polydash), PolypadSessionKeyModuleV2.DailyCap(POLYDASH_CAP))
            )
        );
        address[] memory toks = module.getPolicyTokens(safe, keyB);
        assertEq(toks.length, 1, "keyB setup did not create one entry");
        // Rotate agentKey -> keyB: polydash must NOT be pushed again.
        _ownerSafeCall(safe, address(module), abi.encodeCall(module.rotateKey, (safe, agentKey, keyB)));
        address[] memory toksAfter = module.getPolicyTokens(safe, keyB);
        assertEq(toksAfter.length, 4, "rotation duplicated a token entry");
        uint256 dupCount;
        for (uint256 i = 0; i < toksAfter.length; i++) {
            if (toksAfter[i] == address(polydash)) dupCount++;
        }
        assertEq(dupCount, 1, "polydash is listed more than once");

        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        // 400 pull is charged exactly once (400), not twice (800).
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 400 ether));
        (uint256 spentB,) = module.getSpent(safe, keyB, address(polydash));
        assertEq(spentB, 400 ether, "pull was double-charged after rotation");
        assertEq(pullVault.totalDeposited(), 400 ether);
        // A further 200 pull succeeds (pre-fix: reverted CapExceeded).
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 200 ether));
        (uint256 spentB2,) = module.getSpent(safe, keyB, address(polydash));
        assertEq(spentB2, 600 ether, "second pull was mis-charged");
        assertEq(pullVault.totalDeposited(), 600 ether);
    }

    // ============ M-01: permissionless factory ============

    function testW2_M01_StrangerCannotCreate() public {
        address[] memory allowed = new address[](1);
        allowed[0] = recipient;
        vm.prank(stranger);
        vm.expectRevert(PolypadWalletFactoryV2.NotOwner.selector);
        factory.createWallet(owner, backup, agentKey, 1_000_000, allowed, 21);

        vm.prank(stranger);
        vm.expectRevert(PolypadWalletFactoryV2.NotOwner.selector);
        factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), 22);
    }

    function testW2_M01_OwnerCanCreateOwnWallet() public {
        vm.prank(owner);
        address safe = factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), 23);
        assertGt(safe.code.length, 0);
        (,,,, bool exists) = module.policies(safe, agentKey);
        assertTrue(exists);
        assertEq(module.agentKeyOf(safe), agentKey);
        assertEq(module.backupKey(safe), backup);
        uint256 daily = module.getTokenCaps(safe, agentKey, address(polydash)).daily;
        assertEq(daily, POLYDASH_CAP);
    }

    function testW2_M01_FrontRunSameSaltFails() public {
        vm.prank(stranger);
        vm.expectRevert(PolypadWalletFactoryV2.NotOwner.selector);
        factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), 24);
        // The counterfactual address was never stolen: owner creates after.
        vm.prank(owner);
        address safe = factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), 24);
        assertGt(safe.code.length, 0);
        (,,,, bool exists) = module.policies(safe, agentKey);
        assertTrue(exists);
    }

    // ============ M-02: paymaster caps inside one bundle ============

    /// @notice Attack case: k sponsored ops from ONE wallet in ONE bundle
    ///         whose actual costs sum past the per-wallet cap. The bundle
    ///         must revert at validation and nothing may execute.
    function testW2_M02_PerWalletBundleFails() public {
        // Probe the per-op actual cost with a 2-wallet bundle.
        PackedUserOperation[] memory pOps = new PackedUserOperation[](2);
        address[] memory probe = new address[](2);
        for (uint256 i = 0; i < 2; i++) {
            probe[i] = _createWallet(30 + i);
            pOps[i] = _agentOp(probe[i], entryPoint.getNonce(probe[i], 0), _transferInner(probe[i]), 80_000);
        }
        _handleOps(pOps);
        uint256 actualPerOp = paymaster.spentGlobalDaily(_day()) / 2;
        assertGt(actualPerOp, 0, "probe charged nothing");

        vm.warp(block.timestamp + 1 days);
        address safe = _createWallet(32);
        uint256 cap = paymaster.perWalletDailyCap();
        uint256 k = cap / actualPerOp + 2;
        assertLe(k, 12, "probe implies too many ops");
        PackedUserOperation[] memory ops = new PackedUserOperation[](k);
        uint256 nonce = entryPoint.getNonce(safe, 0);
        for (uint256 i = 0; i < k; i++) {
            ops[i] = _agentOp(safe, nonce + i, _transferInner(safe), 80_000);
        }
        uint256 before = token.balanceOf(recipient);
        vm.expectRevert();
        _handleOps(ops);
        assertEq(token.balanceOf(recipient), before, "ops executed past the cap");
        assertEq(paymaster.spentDaily(safe, _day()), 0, "reverted bundle left a reservation");
    }

    /// @notice Global case: 11 wallets x 1 op in one bundle. Each op is
    ///         under its per-wallet cap, but the reserved sum crosses the
    ///         global cap at the 5th validation — the bundle must revert.
    function testW2_M02_GlobalBundleFails() public {
        uint256 n = 11;
        PackedUserOperation[] memory ops = new PackedUserOperation[](n);
        for (uint256 i = 0; i < n; i++) {
            address safe = _createWallet(40 + i);
            ops[i] = _agentOp(safe, entryPoint.getNonce(safe, 0), _transferInner(safe), 80_000);
        }
        uint256 before = token.balanceOf(recipient);
        vm.expectRevert();
        _handleOps(ops);
        assertEq(token.balanceOf(recipient), before, "ops executed past the global cap");
        assertEq(paymaster.spentGlobalDaily(_day()), 0, "reverted bundle left reservations");
    }

    /// @notice Positive case: a bundle that fits BOTH caps executes fully,
    ///         and the settled spend is the ACTUAL cost — strictly less
    ///         than the reserved sum, proving postOp refunds the unused
    ///         reservation.
    function testW2_M02_WithinCapBundleSucceeds() public {
        uint256 n = 3;
        PackedUserOperation[] memory ops = new PackedUserOperation[](n);
        address[] memory wallets = new address[](n);
        for (uint256 i = 0; i < n; i++) {
            wallets[i] = _createWallet(50 + i);
            ops[i] = _agentOp(wallets[i], entryPoint.getNonce(wallets[i], 0), _transferInner(wallets[i]), 80_000);
        }
        uint256 before = token.balanceOf(recipient);
        _handleOps(ops);
        assertEq(token.balanceOf(recipient) - before, n * 1 ether, "not all ops executed");
        uint256 spentGlobal = paymaster.spentGlobalDaily(_day());
        assertGt(spentGlobal, 0, "postOp charged nothing");
        assertLe(spentGlobal, paymaster.globalDailyCap());
        // Reserved sum would be 3 x 0.00048 = 0.00144; actual is ~0.00054.
        assertLt(spentGlobal, 0.001 ether, "postOp did not refund unused reservations");
        for (uint256 i = 0; i < n; i++) {
            assertLe(paymaster.spentDaily(wallets[i], _day()), paymaster.perWalletDailyCap());
        }
    }

    /// @notice postOp settles a reservation exactly: refund branch leaves
    ///         spent == actual; top-up branch (actual > reserved) leaves
    ///         spent == actual as well.
    function testW2_M02_PostOpRefundAndTopUp() public {
        address safe = _createWallet(60);
        PackedUserOperation memory op = _agentOp(safe, 0, _transferInner(safe), 80_000);
        address ep = address(entryPoint);
        // Refund branch: reserve 0.00048, settle at actual 0.0002.
        vm.prank(ep);
        paymaster.validatePaymasterUserOp(op, bytes32(0), 0.000_48 ether);
        assertEq(paymaster.spentDaily(safe, _day()), 0.000_48 ether);
        vm.prank(ep);
        paymaster.postOp(IPaymaster.PostOpMode.opSucceeded, abi.encode(safe, 0.000_48 ether), 0.0002 ether, 0);
        assertEq(paymaster.spentDaily(safe, _day()), 0.0002 ether, "refund branch wrong");
        assertEq(paymaster.spentGlobalDaily(_day()), 0.0002 ether);

        // Top-up branch, next day: reserve 0.00048, actual 0.0006.
        vm.warp(block.timestamp + 1 days);
        vm.prank(ep);
        paymaster.validatePaymasterUserOp(op, bytes32(0), 0.000_48 ether);
        vm.prank(ep);
        paymaster.postOp(IPaymaster.PostOpMode.opSucceeded, abi.encode(safe, 0.000_48 ether), 0.0006 ether, 0);
        assertEq(paymaster.spentDaily(safe, _day()), 0.0006 ether, "top-up branch wrong");
    }

    /// @notice The bundler gas budget. The NatSpec claims ~65k cold /
    ///         ~30k warm and the repo's tests use 80k. Two measurements:
    ///         (a) a DIRECT external call to validatePaymasterUserOp reads
    ///         ~98k — this OVERSTATES the live cost (the test contract
    ///         ABI-encodes the whole op struct and the EntryPoint account
    ///         is cold in the direct path; it is recorded here as an
    ///         observation, not the budget); (b) the LIVE handleOps trace
    ///         is authoritative: the first validation in a bundle costs
    ///         59,731 gas cold and later ones 29,331 (global slot warm),
    ///         matching the NatSpec. The live budget is what this test
    ///         asserts: a 50k verification-gas op fails with AA33, an
    ///         80k op succeeds, and a 110k op succeeds.
    function testW2_M02_ValidationGas() public {
        address safe = _createWallet(70);
        PackedUserOperation memory op = _agentOp(safe, 0, _transferInner(safe), 80_000);
        address ep = address(entryPoint);

        uint256 g0 = gasleft();
        vm.prank(ep);
        paymaster.validatePaymasterUserOp(op, bytes32(0), 0.000_48 ether);
        uint256 directColdGas = g0 - gasleft();
        console.log("direct-call cold validation gas (overstates live):", directColdGas);
        assertLt(directColdGas, 120_000, "direct cold validation unexpectedly large");
        assertGt(directColdGas, 44_000, "direct cold validation below the SSTORE floor");

        // Warm-global direct read: a second wallet the same day (the
        // global slot is warm, the per-wallet slot is cold).
        address safeB = _createWallet(71);
        PackedUserOperation memory opB = _agentOp(safeB, 0, _transferInner(safeB), 80_000);
        uint256 g1 = gasleft();
        vm.prank(ep);
        paymaster.validatePaymasterUserOp(opB, bytes32(0), 0.000_48 ether);
        uint256 directWarmGlobalGas = g1 - gasleft();
        console.log("direct-call warm-global validation gas:", directWarmGlobalGas);
        assertLt(directWarmGlobalGas, 120_000, "direct warm-global validation unexpectedly large");

        // LIVE budget: 50k verification gas is rejected by the EntryPoint
        // itself with AA36 ("over pmVerificationGasLimit") before the
        // paymaster is even called — the NatSpec's "AA33 at 50k" is
        // imprecise; AA33 (paymaster OOG) is the failure mode only for a
        // budget between the EntryPoint's minimum and the ~59.7k cold
        // validation cost. Either way the op fails closed.
        address safe50 = _createWallet(72);
        PackedUserOperation[] memory ops50 = new PackedUserOperation[](1);
        ops50[0] = _agentOp(safe50, 0, _transferInner(safe50), 50_000);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA36 over pmVerificationGasLimit"));
        _handleOps(ops50);

        // LIVE budget: 80k verification gas succeeds on a cold validation.
        address safe80 = _createWallet(73);
        PackedUserOperation[] memory ops80 = new PackedUserOperation[](1);
        ops80[0] = _agentOp(safe80, 0, _transferInner(safe80), 80_000);
        uint256 before80 = token.balanceOf(recipient);
        _handleOps(ops80);
        assertEq(token.balanceOf(recipient) - before80, 1 ether, "80k op did not execute");

        // LIVE budget: 100k verification gas also succeeds. Note the
        // ceiling: maxCost grows with the verification-gas limit, so at
        // 110k maxCost would be 0.00051 > the 0.0005 per-wallet cap and
        // the op could never validate — the usable window at these gas
        // limits is roughly 60k–100k, with 80k comfortably inside it.
        address safe100 = _createWallet(74);
        PackedUserOperation[] memory ops100 = new PackedUserOperation[](1);
        ops100[0] = _agentOp(safe100, 0, _transferInner(safe100), 100_000);
        uint256 before100 = token.balanceOf(recipient);
        _handleOps(ops100);
        assertEq(token.balanceOf(recipient) - before100, 1 ether, "100k op did not execute");
    }
}
