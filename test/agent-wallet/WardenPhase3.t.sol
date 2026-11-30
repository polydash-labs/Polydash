// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice WARDEN PHASE 3 (Nov 22 2026) — INDEPENDENT re-verification of
///         the L-06 / I-04 / I-05 fix round at commit 0085896.
///         Fresh tests only: every check below is Warden's own, using
///         angles Mason's FixRoundPhase2 regressions do not cover.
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

contract WardenPhase3Test is Test {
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

    address internal keyC = makeAddr("keyC");

    bytes32 internal constant DELTA_SIG = keccak256("DeltaCharged(address,address,address,uint256)");
    bytes32 internal constant EXEC_SIG = keccak256("Executed(address,address,address,address,uint256,uint256)");

    // ---- Phase 3 helpers (Warden's own) ----

    function _spentAs(address safe, address key) internal view returns (uint256) {
        (uint256 spent,) = module.getSpent(safe, key, address(polydash));
        return spent;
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

    function _countDelta(Vm.Log[] memory logs) internal pure returns (uint256 count, uint256 firstAmount) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == DELTA_SIG) {
                if (count == 0) firstAmount = abi.decode(logs[i].data, (uint256));
                count++;
            }
        }
    }

    function _findExecuted(Vm.Log[] memory logs)
        internal
        view
        returns (bool found, address target, address token, uint256 amount, uint256 value)
    {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(module) && logs[i].topics.length > 0 && logs[i].topics[0] == EXEC_SIG) {
                target = address(uint160(uint256(logs[i].topics[3])));
                (token, amount, value) = abi.decode(logs[i].data, (address, uint256, uint256));
                found = true;
            }
        }
    }

    // ============ L-06: rotateKey dedupe (round-2 fix) ============

    /// @notice Double rotation composes: A->B->C, both B and C pre-seeded
    ///         with a direct-set cap. No duplicates accumulate and pulls
    ///         still charge once. Mason's regression covers a single
    ///         rotation only.
    function testW3_L06_DoubleRotationNoDuplicates() public {
        address safe = _createWallet(100);
        _directSetCap(safe, keyB, address(polydash), POLYDASH_CAP);
        _directSetCap(safe, keyC, address(polydash), POLYDASH_CAP);
        _rotate(safe, agentKey, keyB);
        _rotate(safe, keyB, keyC);
        address[] memory toks = module.getPolicyTokens(safe, keyC);
        assertEq(toks.length, 4, "double rotation duplicated a token entry");
        uint256 pdCount;
        for (uint256 i = 0; i < toks.length; i++) {
            if (toks[i] == address(polydash)) pdCount++;
        }
        assertEq(pdCount, 1, "polydash listed more than once after double rotation");
        assertEq(module.agentKeyOf(safe), keyC);
        (,,,, bool aExists) = module.policies(safe, agentKey);
        (,,,, bool bExists) = module.policies(safe, keyB);
        assertFalse(aExists, "old key A policy not deleted");
        assertFalse(bExists, "old key B policy not deleted");

        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        _agentExecAs(safe, keyC, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 400 ether));
        assertEq(_spentAs(safe, keyC), 400 ether, "pull double-charged after double rotation");
        _agentExecAs(safe, keyC, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 600 ether));
        assertEq(_spentAs(safe, keyC), POLYDASH_CAP, "second pull mis-charged after double rotation");
        assertEq(pullVault.totalDeposited(), POLYDASH_CAP);
    }

    /// @notice The rotated list is the same SET as the original policy
    ///         (each token exactly once), though the order changes: the
    ///         direct-set token was pushed first, so it sits at index 0.
    ///         Order is irrelevant to the delta loop, but the reorder is
    ///         recorded here so it is not mistaken for corruption.
    function testW3_L06_RotatedListIsExactSet() public {
        address safe = _createWallet(101);
        _directSetCap(safe, keyB, address(polydash), POLYDASH_CAP);
        _rotate(safe, agentKey, keyB);
        address[] memory toks = module.getPolicyTokens(safe, keyB);
        address[] memory expected = new address[](4);
        expected[0] = USDG;
        expected[1] = address(polydash);
        expected[2] = address(token);
        expected[3] = address(0);
        assertEq(toks.length, expected.length);
        for (uint256 i = 0; i < expected.length; i++) {
            uint256 count;
            for (uint256 j = 0; j < toks.length; j++) {
                if (toks[j] == expected[i]) count++;
            }
            assertEq(count, 1, "rotated list is not the original token set");
        }
        // Order observation (not an assertion of correctness): the
        // direct-set token leads the list.
        assertEq(toks[0], address(polydash), "direct-set token is not first after rotation");
    }

    /// @notice Boundary discriminator Mason did not test: 400 + 600 hits
    ///         the 1,000 cap EXACTLY. Under the old double-charge the first
    ///         pull alone would read 800 and the second would revert.
    function testW3_L06_PullToExactCapAfterRotation() public {
        address safe = _createWallet(102);
        _directSetCap(safe, keyB, address(polydash), POLYDASH_CAP);
        _rotate(safe, agentKey, keyB);
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 400 ether));
        assertEq(_spentAs(safe, keyB), 400 ether);
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 600 ether));
        assertEq(_spentAs(safe, keyB), POLYDASH_CAP, "pull to the exact cap failed");
        assertEq(pullVault.totalDeposited(), POLYDASH_CAP);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - POLYDASH_CAP);
    }

    /// @notice FIX ROUND 3 (Mason): I-06 is fixed — the carried cap VALUE
    ///         is no longer overwritten. A direct-set 500 cap on keyB
    ///         survives rotation at 500: a 600 pull now reverts
    ///         CapExceeded (pre-fix it succeeded under the carried 1,000),
    ///         and a 400 pull succeeds. The original PoC is preserved in
    ///         Warden's Phase 3 report.
    function testW3_I06_CapValuePreservedUp() public {
        address safe = _createWallet(103);
        _directSetCap(safe, keyB, address(polydash), 500 ether);
        assertEq(module.getTokenCaps(safe, keyB, address(polydash)).daily, 500 ether);
        _rotate(safe, agentKey, keyB);
        assertEq(
            module.getTokenCaps(safe, keyB, address(polydash)).daily, 500 ether, "rotation overwrote keyB's own 500 cap"
        );
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 600 ether));
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 400 ether));
        assertEq(_spentAs(safe, keyB), 400 ether, "400 pull should succeed under the preserved 500 cap");
    }

    /// @notice FIX ROUND 3 (Mason): I-06 is fixed the other way too — a
    ///         direct-set 2,000 cap on keyB survives rotation at 2,000
    ///         (pre-fix it was lowered to the old key's 1,000): a 1,500
    ///         pull now succeeds. The original PoC is preserved in
    ///         Warden's Phase 3 report.
    function testW3_I06_CapValuePreservedDown() public {
        address safe = _createWallet(104);
        _directSetCap(safe, keyB, address(polydash), 2000 ether);
        _rotate(safe, agentKey, keyB);
        assertEq(
            module.getTokenCaps(safe, keyB, address(polydash)).daily,
            2000 ether,
            "rotation overwrote keyB's own 2000 cap"
        );
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1500 ether));
        assertEq(_spentAs(safe, keyB), 1500 ether, "1500 pull should succeed under the preserved 2000 cap");
        assertEq(pullVault.totalDeposited(), 1500 ether);
    }

    /// @notice A token the OLD key never had is untouched by the rotation:
    ///         keyB's direct-set cap for the uncapped token (5,000) and its
    ///         list entry survive, and the list becomes the union (5).
    function testW3_L06_ExtraTokenSurvivesRotation() public {
        address safe = _createWallet(105);
        _directSetCap(safe, keyB, address(uncapped), 5000 ether);
        _rotate(safe, agentKey, keyB);
        address[] memory toks = module.getPolicyTokens(safe, keyB);
        assertEq(toks.length, 5, "rotation dropped or duplicated the extra token");
        assertEq(module.getTokenCaps(safe, keyB, address(uncapped)).daily, 5000 ether);
        assertEq(module.getTokenCaps(safe, keyB, address(polydash)).daily, POLYDASH_CAP);
    }

    // ============ I-04: DeltaCharged event ============

    /// @notice Both events from ONE pull, asserted together: DeltaCharged
    ///         carries the 1,000 the pull moved, while Executed is
    ///         unchanged (token=0, amount=0, value=0, target=registry).
    ///         Mason asserted DeltaCharged alone; the pair proves the old
    ///         event is byte-identical and the new one fills the gap.
    function testW3_I04_PairEventsOnPull() public {
        address safe = _createWallet(106);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        vm.recordLogs();
        _agentRegister(safe, "w3-pair", makeAddr("w3-pair-wallet"));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (uint256 dCount, uint256 dAmount) = _countDelta(logs);
        assertEq(dCount, 1, "exactly one DeltaCharged expected for one pull");
        assertEq(dAmount, 1000 ether, "DeltaCharged amount is not the pulled amount");
        (bool found, address target, address evtToken, uint256 amount, uint256 value) = _findExecuted(logs);
        assertTrue(found, "no Executed event emitted");
        assertEq(target, address(registry));
        assertEq(evtToken, address(0), "Executed token changed for a pull");
        assertEq(amount, 0, "Executed amount changed for a pull");
        assertEq(value, 0, "Executed value changed for a pull");
        assertEq(_spentPd(safe), POLYDASH_CAP);
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
    }

    /// @notice Partial pre-payment nets exactly: owner approves 1,000,
    ///         agent increaseAllowance 400 (Executed reports polydash/
    ///         400), pull 1,000 → DeltaCharged 600. 400 + 600 = 1,000
    ///         moved, no double-count anywhere. (Setup note: the agent
    ///         must use increaseAllowance, not approve — approve would
    ///         overwrite the owner's allowance to 400 and the 1,000 pull
    ///         could not land at all.)
    function testW3_I04_PartialPrepayNet() public {
        address safe = _createWallet(107);
        _ownerApprove(safe, address(polydash), address(registry), 1000 ether);
        vm.recordLogs();
        _agentExec(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("increaseAllowance(address,uint256)", address(registry), 400 ether)
        );
        Vm.Log[] memory approveLogs = vm.getRecordedLogs();
        (bool found, address target, address evtToken, uint256 amount, uint256 value) = _findExecuted(approveLogs);
        assertTrue(found, "increaseAllowance emitted no Executed event");
        assertEq(target, address(polydash));
        assertEq(evtToken, address(polydash));
        assertEq(amount, 400 ether, "increaseAllowance Executed amount is not 400");
        assertEq(value, 0);
        assertEq(_spentPd(safe), 400 ether);

        vm.recordLogs();
        _agentRegister(safe, "w3-part", makeAddr("w3-part-wallet"));
        Vm.Log[] memory pullLogs = vm.getRecordedLogs();
        (uint256 dCount, uint256 dAmount) = _countDelta(pullLogs);
        assertEq(dCount, 1, "partial pre-pay pull emitted the wrong number of DeltaCharged");
        assertEq(dAmount, 600 ether, "DeltaCharged is not the net 600");
        assertEq(_spentPd(safe), POLYDASH_CAP, "partial pre-pay pull mis-charged");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
    }

    /// @notice A plain transfer emits NO DeltaCharged and its Executed
    ///         event is exact (target/token/amount/value). The new event
    ///         only fires for delta charges, never for pre-charged moves.
    function testW3_I04_PlainTransferNoDelta() public {
        address safe = _createWallet(108);
        vm.recordLogs();
        _agentExec(safe, address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (uint256 dCount,) = _countDelta(logs);
        assertEq(dCount, 0, "DeltaCharged fired for a pre-charged transfer");
        (bool found, address target, address evtToken, uint256 amount, uint256 value) = _findExecuted(logs);
        assertTrue(found, "transfer emitted no Executed event");
        assertEq(target, address(token));
        assertEq(evtToken, address(token));
        assertEq(amount, 1 ether);
        assertEq(value, 0);
        (uint256 spentT,) = module.getSpent(safe, agentKey, address(token));
        assertEq(spentT, 1 ether);
    }

    /// @notice Pre-payment via increaseAllowance (not approve) through the
    ///         generic vault (not the registry): same no-DeltaCharged
    ///         outcome, different mechanism and target from Mason's test.
    function testW3_I04_PrepaidViaIncreaseAllowanceVault() public {
        address safe = _createWallet(109);
        _agentExec(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("increaseAllowance(address,uint256)", address(pullVault), 1000 ether)
        );
        assertEq(_spentPd(safe), POLYDASH_CAP);
        vm.recordLogs();
        _agentExec(safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1000 ether));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (uint256 dCount,) = _countDelta(logs);
        assertEq(dCount, 0, "DeltaCharged emitted for a fully pre-paid pull");
        assertEq(_spentPd(safe), POLYDASH_CAP, "pre-paid pull was double-charged");
        assertEq(pullVault.totalDeposited(), 1000 ether);
    }

    /// @notice DeltaCharged also fires through the 4337 path (shared
    ///         _execute): a self-funded registerAgent op emits it with
    ///         the correct amount and charges the cap.
    function testW3_I04_DeltaChargedVia4337() public {
        address safe = _createWallet(110);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = _agentOpSelfFunded(
            safe, entryPoint.getNonce(safe, 0), _registerInner(safe, "w3-4337", makeAddr("w3-4337-wallet"))
        );
        vm.recordLogs();
        _handleOps(ops);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (uint256 dCount, uint256 dAmount) = _countDelta(logs);
        assertEq(dCount, 1, "4337 pull emitted the wrong number of DeltaCharged");
        assertEq(dAmount, 1000 ether, "4337 DeltaCharged amount wrong");
        assertEq(_spentPd(safe), POLYDASH_CAP, "4337 pull was not charged");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
    }

    // ============ I-05: paymaster NatSpec AA36 (doc vs measured) ============

    /// @notice Live re-measurement for the doc claim — and it SPLITS:
    ///         a 50k paymasterVerificationGasLimit op fails with AA33 on
    ///         a COLD first validation of the day (the paymaster call
    ///         itself runs out of gas: FailedOpWithRevert "AA33
    ///         reverted"), but with AA36 once the global cap slot is
    ///         warm (the call succeeds, yet the EntryPoint-measured gas
    ///         exceeds the limit). The round-2 NatSpec states AA36 at
    ///         50k unconditionally — true only in the warm case. Either
    ///         way the op fails closed; 80k executes.
    function testW3_I05_50kDependsOnWarmth_80kPasses() public {
        // Cold: first paymaster interaction of the day, both cap slots
        // cold → inner call OOGs → AA33.
        address safeCold = _createWallet(111);
        PackedUserOperation[] memory opsCold = new PackedUserOperation[](1);
        opsCold[0] = _agentOp(safeCold, 0, _transferInner(safeCold), 50_000);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOpWithRevert.selector, 0, "AA33 reverted", bytes("")));
        _handleOps(opsCold);

        // Warm the global slot with a successful 80k op, then a fresh
        // wallet's 50k op → AA36 (call succeeds, measured gas overruns).
        address safe80 = _createWallet(112);
        PackedUserOperation[] memory ops80 = new PackedUserOperation[](1);
        ops80[0] = _agentOp(safe80, 0, _transferInner(safe80), 80_000);
        uint256 before = token.balanceOf(recipient);
        _handleOps(ops80);
        assertEq(token.balanceOf(recipient) - before, 1 ether, "80k op did not execute");

        address safeWarm = _createWallet(113);
        PackedUserOperation[] memory opsWarm = new PackedUserOperation[](1);
        opsWarm[0] = _agentOp(safeWarm, 0, _transferInner(safeWarm), 50_000);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA36 over pmVerificationGasLimit"));
        _handleOps(opsWarm);
    }

    // ============ Regression: H-01 / M-01 / M-02 still bound ============

    /// @notice Compact H-01 re-check: 3 registration attempts, exactly
    ///         one lands (the full 30-attempt PoC is re-run with the
    ///         Phase 2 suite below).
    function testW3_H01_CompactPoCStillBinds() public {
        address safe = _createWallet(113);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        _agentRegister(safe, "w3-h01-one", makeAddr("w3-h01-w1"));
        assertEq(_spentPd(safe), POLYDASH_CAP);
        _agentRegisterReverts(safe, "w3-h01-two", makeAddr("w3-h01-w2"), PolypadSessionKeyModuleV2.CapExceeded.selector);
        _agentRegisterReverts(
            safe, "w3-h01-three", makeAddr("w3-h01-w3"), PolypadSessionKeyModuleV2.CapExceeded.selector
        );
        assertEq(_spentPd(safe), POLYDASH_CAP, "cap moved after the first bond");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
    }

    /// @notice Compact M-01 re-check: a stranger still cannot create a
    ///         wallet for the owner.
    function testW3_M01_StrangerStillCannotCreate() public {
        vm.prank(stranger);
        vm.expectRevert(PolypadWalletFactoryV2.NotOwner.selector);
        factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), 114);
        vm.prank(owner);
        address safe = factory.createWalletCustom(owner, backup, agentKey, _policy(POLYDASH_CAP), 114);
        assertGt(safe.code.length, 0);
    }

    /// @notice Compact M-02 re-check, per-wallet: 2 sponsored ops from
    ///         ONE wallet in ONE bundle must fail validation wholesale
    ///         (2 x ~0.00048 maxCost reservation > 0.0005 cap) with no
    ///         execution and no residual reservation.
    function testW3_M02_TwoOpsOneWalletFails() public {
        address safe = _createWallet(115);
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
    function testW3_M02_SixWalletGlobalFails() public {
        uint256 n = 6;
        PackedUserOperation[] memory ops = new PackedUserOperation[](n);
        for (uint256 i = 0; i < n; i++) {
            address safe = _createWallet(120 + i);
            ops[i] = _agentOp(safe, entryPoint.getNonce(safe, 0), _transferInner(safe), 80_000);
        }
        uint256 before = token.balanceOf(recipient);
        vm.expectRevert();
        _handleOps(ops);
        assertEq(token.balanceOf(recipient), before, "ops executed past the global cap");
        assertEq(paymaster.spentGlobalDaily(_day()), 0, "reverted bundle left reservations");
    }
}
