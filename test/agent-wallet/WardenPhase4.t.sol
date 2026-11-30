// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice WARDEN PHASE 4 (Nov 22 2026) — INDEPENDENT re-verification of
///         the I-06 / I-05 fix round at commit 9f43140 (parent 0085896).
///         Fresh tests only: every check below is Warden's own, written
///         from the Phase 3 report (not from Mason's FixRoundPhase3
///         assertions). Angles Mason's regressions do not cover: the
///         zero-cap edge (a direct-set 0 cap must survive rotation, not
///         be overwritten by the old key's 1,000), a double rotation in
///         which BOTH the intermediate and final keys pre-seeded caps
///         (the second rotation must preserve the final key's own TKN
///         cap AND inherit the intermediate key's preserved POLYDASH
///         cap), and a fresh-key control proving the carry still works
///         when the new key has no caps at all. I-05 is re-measured
///         live (cold AA33 / warm AA36 / 80k passes) on the new commit.
///         Regression: compact H-01 / M-01 / M-02 checks.
import {Test} from "forge-std/Test.sol";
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

interface IW4Registry {
    function registerAgent(string calldata name, address wallet, address agentAccount)
        external
        returns (uint256 agentId);
    function unregisterAgent(uint256 agentId) external;
    function agentIdByWallet(address wallet) external view returns (uint256);
}

contract W4MockIdentity {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

/// @dev MockERC20 plus increase/decreaseAllowance (OZ v5 removed them).
contract W4MockERC20Allowances is MockERC20 {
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
contract W4MockPullVault {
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

contract WardenPhase4Test is Test {
    EntryPoint internal entryPoint;
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    W4MockIdentity internal identity;

    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E17;
    address internal owner;
    address internal agentKey;
    address internal keyB = makeAddr("keyB-w4");
    address internal keyC = makeAddr("keyC-w4");
    address internal backup = makeAddr("backup-w4");
    address internal recipient = makeAddr("recipient-w4");
    address internal stranger = makeAddr("stranger-w4");
    address internal bundler = makeAddr("bundler-w4");

    W4MockERC20Allowances internal polydash;
    MockERC20 internal token;
    IW4Registry internal registry;
    W4MockPullVault internal pullVault;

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
        identity = new W4MockIdentity();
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
        polydash = new W4MockERC20Allowances("POLYDASH", "PDASH", 0);
        token = new MockERC20("Token", "TKN", 0);
        registry = IW4Registry(deployCode("AgentRegistry.sol:AgentRegistry", abi.encode(address(polydash), owner)));
        pullVault = new W4MockPullVault(polydash);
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
        address[] memory allowed = new address[](4);
        allowed[0] = address(polydash);
        allowed[1] = address(token);
        allowed[2] = address(registry);
        allowed[3] = address(pullVault);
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
        vm.prank(owner);
        safe = factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), saltNonce);
        deal(safe, 10 ether);
        polydash.mint(safe, SAFE_POLYDASH);
        token.mint(safe, 1000 ether);
    }

    function _ownerSafeCall(address safe, address target, bytes memory data) internal {
        Safe s = Safe(payable(safe));
        bytes32 txHash = s.getTransactionHash(
            target, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce()
        );
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = Safe(payable(safe))
            .execTransaction(target, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner Safe call failed");
    }

    function _ownerApprove(address safe, address tokenAddr, address spender, uint256 amount) internal {
        _ownerSafeCall(safe, tokenAddr, abi.encodeWithSignature("approve(address,uint256)", spender, amount));
    }

    function _agentExecAs(address safe, address key, address to, uint256 value, bytes memory data) internal {
        vm.prank(key);
        module.execute(safe, to, value, data, EnumOperationV2.Call);
    }

    function _agentRegister(address safe, string memory name, address wallet) internal returns (uint256 agentId) {
        vm.prank(agentKey);
        module.execute(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature("registerAgent(string,address,address)", name, wallet, address(0)),
            EnumOperationV2.Call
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

    function _spentAs(address safe, address key) internal view returns (uint256) {
        (uint256 spent,) = module.getSpent(safe, key, address(polydash));
        return spent;
    }

    function _day() internal view returns (uint256) {
        return block.timestamp / 1 days;
    }

    function _directSetCap(address safe, address key, address tokenAddr, uint256 daily) internal {
        _ownerSafeCall(
            safe,
            address(module),
            abi.encodeCall(module.setTokenCaps, (safe, key, tokenAddr, PolypadSessionKeyModuleV2.DailyCap(daily)))
        );
    }

    function _rotate(address safe, address oldKey, address newKey) internal {
        _ownerSafeCall(safe, address(module), abi.encodeCall(module.rotateKey, (safe, oldKey, newKey)));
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

    // ============ I-06: rotation must preserve the new key's own caps ============

    /// @notice Phase 3 repro values, up direction: direct-set 500 on keyB
    ///         survives rotation at 500. A 600 pull reverts CapExceeded
    ///         (pre-fix it succeeded under the carried 1,000); a 400 pull
    ///         succeeds and is charged exactly 400.
    function testW4_I06_Cap500Preserved_ExactRepro() public {
        address safe = _createWallet(201);
        _directSetCap(safe, keyB, address(polydash), 500 ether);
        _rotate(safe, agentKey, keyB);
        assertEq(
            module.getTokenCaps(safe, keyB, address(polydash)).daily, 500 ether, "rotation overwrote keyB's own 500 cap"
        );
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 600 ether));
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 400 ether));
        assertEq(_spentAs(safe, keyB), 400 ether, "400 pull mis-charged under the preserved 500 cap");
        assertEq(pullVault.totalDeposited(), 400 ether);
    }

    /// @notice Phase 3 repro values, down direction: direct-set 2,000 on
    ///         keyB survives rotation at 2,000 (pre-fix it was lowered to
    ///         the old key's 1,000). A 1,500 pull succeeds, charged 1,500.
    function testW4_I06_Cap2000Preserved_ExactRepro() public {
        address safe = _createWallet(202);
        _directSetCap(safe, keyB, address(polydash), 2000 ether);
        _rotate(safe, agentKey, keyB);
        assertEq(
            module.getTokenCaps(safe, keyB, address(polydash)).daily,
            2000 ether,
            "rotation overwrote keyB's own 2000 cap"
        );
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1500 ether));
        assertEq(_spentAs(safe, keyB), 1500 ether, "1500 pull mis-charged under the preserved 2000 cap");
        assertEq(pullVault.totalDeposited(), 1500 ether);
    }

    /// @notice Tokens the new key has no cap for still inherit the old
    ///         key's values (union preserved): USDG 100_000_000, TKN 20,
    ///         ETH 2 — while POLYDASH keeps its own direct-set 500.
    function testW4_I06_UnsetTokensInheritOldValues() public {
        address safe = _createWallet(203);
        _directSetCap(safe, keyB, address(polydash), 500 ether);
        _rotate(safe, agentKey, keyB);
        assertEq(module.getTokenCaps(safe, keyB, address(polydash)).daily, 500 ether, "POLYDASH cap not preserved");
        assertEq(module.getTokenCaps(safe, keyB, USDG).daily, 100_000_000, "USDG cap not inherited");
        assertEq(module.getTokenCaps(safe, keyB, address(token)).daily, 20 ether, "TKN cap not inherited");
        assertEq(module.getTokenCaps(safe, keyB, address(0)).daily, 2 ether, "ETH cap not inherited");
    }

    /// @notice Zero-cap edge (Mason's tests do not cover it): a direct-set
    ///         0 cap on keyB must survive rotation at 0 — `setTokenCaps`
    ///         sets `_hasTokenCap` even for a 0 value, so the skip guard
    ///         must treat 0 as "has a cap". Pre-fix the 0 became 1,000.
    ///         Any pull must revert CapExceeded.
    function testW4_I06_ZeroCapPreserved() public {
        address safe = _createWallet(204);
        _directSetCap(safe, keyB, address(polydash), 0);
        _rotate(safe, agentKey, keyB);
        assertEq(module.getTokenCaps(safe, keyB, address(polydash)).daily, 0, "rotation overwrote keyB's own 0 cap");
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1 ether));
        assertEq(pullVault.totalDeposited(), 0, "tokens moved past a preserved 0 cap");
    }

    /// @notice Double rotation with BOTH keys pre-seeded (Mason's tests
    ///         seed only one key per rotation): B pre-seeds POLYDASH 500,
    ///         C pre-seeds TKN 7. After A→B→C, C must keep its own TKN 7
    ///         (not B's 20), inherit B's preserved POLYDASH 500 (C had no
    ///         POLYDASH cap — the carry composes across rotations), and
    ///         inherit USDG/ETH. The list is the exact 4-token set, each
    ///         once; boundary pulls 400 + 100 as C charge exactly 400
    ///         then 500 (the preserved cap — a further pull reverts);
    ///         both old keys' token lists are deleted.
    function testW4_I06_DoubleRotationPreservesBothKeysCaps() public {
        address safe = _createWallet(205);
        _directSetCap(safe, keyB, address(polydash), 500 ether);
        _directSetCap(safe, keyC, address(token), 7 ether);
        _rotate(safe, agentKey, keyB);
        assertEq(module.getTokenCaps(safe, keyB, address(polydash)).daily, 500 ether, "first rotation lost B's 500 cap");
        _rotate(safe, keyB, keyC);
        assertEq(module.getTokenCaps(safe, keyC, address(polydash)).daily, 500 ether, "C did not inherit B's 500 cap");
        assertEq(
            module.getTokenCaps(safe, keyC, address(token)).daily, 7 ether, "second rotation overwrote C's own 7 cap"
        );
        assertEq(module.getTokenCaps(safe, keyC, USDG).daily, 100_000_000, "USDG cap not inherited");
        assertEq(module.getTokenCaps(safe, keyC, address(0)).daily, 2 ether, "ETH cap not inherited");
        address[] memory toks = module.getPolicyTokens(safe, keyC);
        assertEq(toks.length, 4, "rotation duplicated or dropped a token entry");
        uint256 pdCount;
        for (uint256 i = 0; i < toks.length; i++) {
            if (toks[i] == address(polydash)) pdCount++;
        }
        assertEq(pdCount, 1, "POLYDASH listed more than once after double rotation");
        assertEq(module.getPolicyTokens(safe, agentKey).length, 0, "old key A list not deleted");
        assertEq(module.getPolicyTokens(safe, keyB).length, 0, "old key B list not deleted");
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        _agentExecAs(safe, keyC, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 400 ether));
        assertEq(_spentAs(safe, keyC), 400 ether, "first pull mis-charged after double rotation");
        _agentExecAs(safe, keyC, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 100 ether));
        assertEq(_spentAs(safe, keyC), 500 ether, "boundary pull to the exact preserved cap failed");
        assertEq(pullVault.totalDeposited(), 500 ether);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        _agentExecAs(safe, keyC, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1 ether));
    }

    /// @notice Fresh-key control: rotating to a key with NO direct-set
    ///         caps must still carry every old value (the skip guard must
    ///         not suppress the carry when the new key is empty).
    function testW4_I06_RotationToFreshKeyCarriesAll() public {
        address safe = _createWallet(206);
        _rotate(safe, agentKey, keyB);
        assertEq(module.getTokenCaps(safe, keyB, address(polydash)).daily, POLYDASH_CAP, "POLYDASH cap not carried");
        assertEq(module.getTokenCaps(safe, keyB, USDG).daily, 100_000_000, "USDG cap not carried");
        assertEq(module.getTokenCaps(safe, keyB, address(token)).daily, 20 ether, "TKN cap not carried");
        assertEq(module.getTokenCaps(safe, keyB, address(0)).daily, 2 ether, "ETH cap not carried");
        assertEq(module.getPolicyTokens(safe, keyB).length, 4, "fresh-key list is not the exact carried set");
    }

    // ============ I-05: NatSpec correction, re-measured live ============

    /// @notice Re-measurement on 9f43140 (paymaster source is NatSpec-only
    ///         changed, so the behavior must be identical to Phase 3):
    ///         cold first validation of the day at 50k fails AA33
    ///         (paymaster call OOG); after a successful 80k op warms the
    ///         global slot, a fresh wallet's 50k op fails AA36; 80k
    ///         executes. The NatSpec now states both cases.
    function testW4_I05_ColdWarmReMeasured() public {
        address safeCold = _createWallet(211);
        PackedUserOperation[] memory opsCold = new PackedUserOperation[](1);
        opsCold[0] = _agentOp(safeCold, 0, _transferInner(safeCold), 50_000);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOpWithRevert.selector, 0, "AA33 reverted", bytes("")));
        _handleOps(opsCold);

        address safe80 = _createWallet(212);
        PackedUserOperation[] memory ops80 = new PackedUserOperation[](1);
        ops80[0] = _agentOp(safe80, 0, _transferInner(safe80), 80_000);
        uint256 before = token.balanceOf(recipient);
        _handleOps(ops80);
        assertEq(token.balanceOf(recipient) - before, 1 ether, "80k op did not execute");

        address safeWarm = _createWallet(213);
        PackedUserOperation[] memory opsWarm = new PackedUserOperation[](1);
        opsWarm[0] = _agentOp(safeWarm, 0, _transferInner(safeWarm), 50_000);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA36 over pmVerificationGasLimit"));
        _handleOps(opsWarm);
    }

    // ============ Regression: H-01 / M-01 / M-02 still bound ============

    /// @notice Compact H-01 re-check: 3 registration attempts, exactly
    ///         one lands (the full 30-attempt PoC re-runs with the
    ///         Phase 2 suite below).
    function testW4_H01_CompactPoCStillBinds() public {
        address safe = _createWallet(214);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        _agentRegister(safe, "w4-h01-one", makeAddr("w4-h01-w1"));
        (uint256 spent,) = module.getSpent(safe, agentKey, address(polydash));
        assertEq(spent, POLYDASH_CAP);
        _agentRegisterReverts(safe, "w4-h01-two", makeAddr("w4-h01-w2"), PolypadSessionKeyModuleV2.CapExceeded.selector);
        _agentRegisterReverts(
            safe, "w4-h01-three", makeAddr("w4-h01-w3"), PolypadSessionKeyModuleV2.CapExceeded.selector
        );
        (spent,) = module.getSpent(safe, agentKey, address(polydash));
        assertEq(spent, POLYDASH_CAP, "cap moved after the first bond");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
    }

    /// @notice Compact M-01 re-check: a stranger still cannot create a
    ///         wallet for the owner; the owner still can.
    function testW4_M01_StrangerStillCannotCreate() public {
        vm.prank(stranger);
        vm.expectRevert(PolypadWalletFactoryV2.NotOwner.selector);
        factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), 215);
        vm.prank(owner);
        address safe = factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), 215);
        assertGt(safe.code.length, 0);
    }

    /// @notice Compact M-02 re-check, per-wallet: 2 sponsored ops from
    ///         ONE wallet in ONE bundle must fail validation wholesale
    ///         (2 x ~0.00048 maxCost reservation > 0.0005 cap) with no
    ///         execution and no residual reservation.
    function testW4_M02_TwoOpsOneWalletFails() public {
        address safe = _createWallet(216);
        uint256 nonce = entryPoint.getNonce(safe, 0);
        PackedUserOperation[] memory ops = new PackedUserOperation[](2);
        ops[0] = _agentOp(safe, nonce, _transferInner(safe), 80_000);
        ops[1] = _agentOp(safe, nonce + 1, _transferInner(safe), 80_000);
        uint256 before = token.balanceOf(recipient);
        vm.expectRevert();
        _handleOps(ops);
        assertEq(token.balanceOf(recipient), before, "ops executed past the per-wallet cap");
        assertEq(paymaster.spentDaily(safe, _day()), 0, "reverted bundle left a reservation");
    }

    /// @notice Compact M-02 re-check, global: 6 wallets x 1 op in one
    ///         bundle must fail validation (6 x ~0.00048 > 0.002 global
    ///         cap) with no execution and no residual reservations.
    function testW4_M02_SixWalletGlobalFails() public {
        uint256 n = 6;
        PackedUserOperation[] memory ops = new PackedUserOperation[](n);
        for (uint256 i = 0; i < n; i++) {
            address safe = _createWallet(220 + i);
            ops[i] = _agentOp(safe, entryPoint.getNonce(safe, 0), _transferInner(safe), 80_000);
        }
        uint256 before = token.balanceOf(recipient);
        vm.expectRevert();
        _handleOps(ops);
        assertEq(token.balanceOf(recipient), before, "ops executed past the global cap");
        assertEq(paymaster.spentGlobalDaily(_day()), 0, "reverted bundle left reservations");
    }
}
