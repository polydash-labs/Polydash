// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice FIX ROUND (Mason, Nov 22 2026) — regression tests for Warden's
///         first review (Internal Review, agent-wallet v2, commit 639529b).
///         Covers exactly the three findings Jon approved fixing:
///         H-01 pull-pattern cap bypass (balance-delta accounting),
///         M-01 permissionless factory (owner-only creation),
///         M-02 paymaster intra-bundle cap breach (maxCost reservation).
///         Each test asserts the FIXED behavior. Warden's original repro
///         tests (AuditV2PullPattern.t.sol, AuditV2PaymasterBundle*.t.sol)
///         were updated alongside to assert the fix; the exploit PoCs are
///         preserved in git history (commit 639529b) and in Warden's
///         report at hidden_files/team/audit/2026-11-22.md.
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

/// @dev Minimal AgentRegistry interface (same shape as in the audit file:
///      the real contract is `pragma solidity 0.8.24` EXACT, so its
///      artifact is deployed via deployCode instead of importing source).
interface IAgentRegistryFix {
    function registerAgent(string calldata name, address wallet, address agentAccount)
        external
        returns (uint256 agentId);
    function unregisterAgent(uint256 agentId) external;
    function agentIdByWallet(address wallet) external view returns (uint256);
}

contract MockIdentityRegistryFix {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

/// @notice MockERC20 plus increase/decreaseAllowance (OpenZeppelin v5
///         removed them): the module supports the two selectors, so the
///         fix-round tests need a token that implements them.
contract MockERC20Allowances is MockERC20 {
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

/// @notice Generic pull-pattern contract: deposit() pulls `amount` of the
///         token from the caller via transferFrom.
contract MockPullVaultFix {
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

contract FixRoundH01M01M02Test is Test {
    EntryPoint internal entryPoint;
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockIdentityRegistryFix internal identity;

    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E17;
    address internal owner;
    address internal agentKey;
    address internal backup = makeAddr("backup");
    address internal recipient = makeAddr("recipient");
    address internal stranger = makeAddr("stranger");
    address internal bundler = makeAddr("bundler");

    MockERC20Allowances internal polydash;
    MockERC20 internal token;
    IAgentRegistryFix internal registry;
    MockPullVaultFix internal pullVault;

    uint256 internal constant SAFE_POLYDASH = 100_000 ether;
    uint256 internal constant POLYDASH_CAP = 1000 ether; // one bond / day

    function setUp() public {
        owner = vm.addr(ownerPk);
        agentKey = vm.addr(agentPk);
        entryPoint = new EntryPoint();
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(address(entryPoint), address(module));
        identity = new MockIdentityRegistryFix();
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
        polydash = new MockERC20Allowances("POLYDASH", "PDASH", 0);
        token = new MockERC20("Token", "TKN", 0);
        registry =
            IAgentRegistryFix(deployCode("AgentRegistry.sol:AgentRegistry", abi.encode(address(polydash), owner)));
        pullVault = new MockPullVaultFix(polydash);
        deal(address(paymaster), 0.01 ether);
        paymaster.depositToEntryPoint(0.01 ether);
        paymaster.setActive(true);
    }

    // ---- Shared helpers ----

    /// @notice Wallet with a POLYDASH cap of 1,000/day, registry + vault
    ///         allowlisted, and a 20-ether cap on the 4337 transfer token.
    function _createWallet(uint256 saltNonce) internal returns (address safe) {
        address[] memory tokens = new address[](4);
        tokens[0] = USDG;
        tokens[1] = address(polydash);
        tokens[2] = address(token);
        tokens[3] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](4);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(POLYDASH_CAP);
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(20 ether);
        caps[3] = PolypadSessionKeyModuleV2.DailyCap(2 ether);
        address[] memory allowed = new address[](5);
        allowed[0] = address(polydash);
        allowed[1] = address(token);
        allowed[2] = address(registry);
        allowed[3] = address(pullVault);
        allowed[4] = recipient;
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
        polydash.mint(safe, SAFE_POLYDASH);
        token.mint(safe, 1000 ether);
    }

    function _policyForOwner(uint256 saltNonce)
        internal
        view
        returns (PolypadWalletFactoryV2.PolicyInput memory policy)
    {
        address[] memory tokens = new address[](4);
        tokens[0] = USDG;
        tokens[1] = address(polydash);
        tokens[2] = address(token);
        tokens[3] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](4);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(POLYDASH_CAP);
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(20 ether);
        caps[3] = PolypadSessionKeyModuleV2.DailyCap(2 ether);
        address[] memory allowed = new address[](5);
        allowed[0] = address(polydash);
        allowed[1] = address(token);
        allowed[2] = address(registry);
        allowed[3] = address(pullVault);
        allowed[4] = recipient;
        policy = PolypadWalletFactoryV2.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
        saltNonce; // salt is chosen by the caller, not the policy
    }

    /// @notice Owner grants an allowance via a DIRECT Safe transaction
    ///         (bypasses the module entirely — owner txs don't go through it).
    function _ownerApprove(address safe, address tokenAddr, address spender, uint256 amount) internal {
        Safe s = Safe(payable(safe));
        bytes memory data = abi.encodeWithSignature("approve(address,uint256)", spender, amount);
        bytes32 txHash = s.getTransactionHash(
            tokenAddr, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce()
        );
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok =
            s.execTransaction(tokenAddr, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner approve failed");
    }

    function _agentExecute(address safe, address to, uint256 value, bytes memory data) internal {
        vm.prank(agentKey);
        module.execute(safe, to, value, data, EnumOperationV2.Call);
    }

    function _agentRegister(address safe, string memory name, address wallet) internal returns (uint256 agentId) {
        _agentExecute(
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

    function _spent(address safe) internal view returns (uint256) {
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

    /// @notice A sponsored agent UserOp: token transfer of 1 ether via the
    ///         session-key module. maxCost is 0.00048 ETH, just under the
    ///         0.0005 per-wallet cap. The paymaster validation gas is 80k
    ///         (not 50k): the M-02 fix makes validation WRITE (two maxCost
    ///         reservations, ~44k gas cold on first touch), so a 50k
    ///         validation budget runs out of gas (AA33).
    function _sponsoredAgentOp(address safe, uint256 nonce) internal view returns (PackedUserOperation memory op) {
        op.sender = safe;
        op.nonce = nonce;
        op.initCode = "";
        op.accountGasLimits = _packGas(150_000, 150_000);
        op.preVerificationGas = 50_000;
        op.gasFees = _packFees(1 gwei, 1 gwei);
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

    // ============ H-01: pull-pattern cap bypass ============

    /// @notice The original PoC, replayed against the fix: owner
    ///         pre-approved the registry with a max allowance; the agent
    ///         tries to register 30 fresh wallets (one 1,000 bond each).
    ///         Exactly ONE succeeds — spent == cap — and the other 29
    ///         revert CapExceeded. Pre-fix this drained 30,000 with spent 0.
    function testH01_PoC_ThirtyRegistrations_BindsToCap() public {
        address safe = _createWallet(1);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);

        uint256 succeeded;
        for (uint256 i = 0; i < 30; i++) {
            address w = makeAddr(string.concat("poc-wallet-", vm.toString(i)));
            if (i == 0) {
                uint256 id = _agentRegister(safe, "poc-0", w);
                assertGt(id, 0);
                succeeded++;
            } else {
                _agentRegisterReverts(
                    safe, string.concat("poc-", vm.toString(i)), w, PolypadSessionKeyModuleV2.CapExceeded.selector
                );
            }
        }
        assertEq(succeeded, 1, "more than one bond escaped the cap");
        assertEq(_spent(safe), POLYDASH_CAP, "pull was not charged to the cap");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - 1000 ether);
    }

    /// @notice Warden's escape #2 (cross-day leftover allowance): an
    ///         approval granted on day 1 is pre-paid ONLY for day 1. A pull
    ///         on day 2 is charged to day 2 in full, so the day-2 cap still
    ///         binds and a second day-2 pull reverts. The owner tops the
    ///         allowance up to max so the second day-2 pull can reach the
    ///         cap check at all (the agent's own 1,000 allowance is fully
    ///         consumed by the first day-2 pull).
    function testH01_CrossDayLeftoverAllowance_ChargesDayTwo() public {
        address safe = _createWallet(2);
        uint256 day1 = _day();
        // Day 1: agent approves one bond; charged to day 1.
        _agentExecute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1000 ether)
        );
        assertEq(_spent(safe), POLYDASH_CAP);
        assertEq(module.spentDaily(safe, agentKey, address(polydash), day1), POLYDASH_CAP);
        // Owner tops the allowance up to max (direct Safe tx, no charge,
        // no pre-payment) so day 2 has allowance to pull against.
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);

        // Day 2: the leftover allowance does NOT carry its pre-payment.
        vm.warp(block.timestamp + 1 days);
        uint256 day2 = _day();
        address w1 = makeAddr("day2-wallet-1");
        _agentRegister(safe, "day2-one", w1);
        assertEq(_spent(safe), POLYDASH_CAP, "day-2 pull was not charged");
        assertEq(module.spentDaily(safe, agentKey, address(polydash), day2), POLYDASH_CAP);
        // Day 1's bucket is untouched by the day-2 pull.
        assertEq(module.spentDaily(safe, agentKey, address(polydash), day1), POLYDASH_CAP);
        // Second day-2 pull: cap exhausted.
        address w2 = makeAddr("day2-wallet-2");
        _agentRegisterReverts(safe, "day2-two", w2, PolypadSessionKeyModuleV2.CapExceeded.selector);
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
    }

    /// @notice Generic pull-vault: an oversized deposit reverts, a
    ///         cap-sized deposit succeeds and is fully charged, a second
    ///         deposit reverts. The fix is about the pull shape, not the
    ///         registry specifically.
    function testH01_GenericPullVault_Bounded() public {
        address safe = _createWallet(3);
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);

        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 5000 ether), EnumOperationV2.Call
        );
        assertEq(pullVault.totalDeposited(), 0);
        assertEq(_spent(safe), 0);

        _agentExecute(safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1000 ether));
        assertEq(_spent(safe), POLYDASH_CAP, "pull was not charged");
        assertEq(pullVault.totalDeposited(), 1000 ether);
        assertEq(polydash.balanceOf(address(pullVault)), 1000 ether);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - 1000 ether);

        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1000 ether), EnumOperationV2.Call
        );
        assertEq(pullVault.totalDeposited(), 1000 ether);
    }

    /// @notice No double charge: an agent-granted approval is charged
    ///         once (at approve time); the pull that consumes it is offset
    ///         by the same-day pre-payment, so spent does not move.
    function testH01_AgentApprovedPull_NotDoubleCharged() public {
        address safe = _createWallet(4);
        _agentExecute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1000 ether)
        );
        assertEq(_spent(safe), POLYDASH_CAP);
        (uint256 prepaid,) = module.prepaidAllowance(safe, agentKey, address(polydash), address(registry));
        assertEq(prepaid, 1000 ether, "approve did not record the pre-payment");

        address w1 = makeAddr("offset-wallet-1");
        _agentRegister(safe, "offset-one", w1);
        assertEq(_spent(safe), POLYDASH_CAP, "pull was double-charged");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
        (uint256 prepaidAfter,) = module.prepaidAllowance(safe, agentKey, address(polydash), address(registry));
        assertEq(prepaidAfter, 0, "pre-payment was not consumed by the pull");

        // Allowance exhausted: the next registration fails at the token,
        // not the cap (spent is already at the cap, so a fresh approval
        // is also impossible).
        address w2 = makeAddr("offset-wallet-2");
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.ModuleCallFailed.selector);
        module.execute(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature("registerAgent(string,address,address)", "offset-two", w2, address(0)),
            EnumOperationV2.Call
        );
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1),
            EnumOperationV2.Call
        );
    }

    /// @notice increaseAllowance behaves like approve (charged, pre-paid,
    ///         offset on pull); decreaseAllowance is not charged and
    ///         shrinks the pre-payment to match the reduced allowance.
    function testH01_IncreaseAndDecreaseAllowance() public {
        // increaseAllowance: charged at grant, offset on pull.
        address safe = _createWallet(5);
        _agentExecute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("increaseAllowance(address,uint256)", address(registry), 1000 ether)
        );
        assertEq(_spent(safe), POLYDASH_CAP);
        address w1 = makeAddr("inc-wallet-1");
        _agentRegister(safe, "inc-one", w1);
        assertEq(_spent(safe), POLYDASH_CAP, "increaseAllowance pull was double-charged");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("increaseAllowance(address,uint256)", address(registry), 1),
            EnumOperationV2.Call
        );

        // decreaseAllowance: shrinks the pre-payment, no charge. The
        // pull here is a vault deposit (the registry always pulls a
        // fixed 1,000 bond, which a reduced 600 allowance cannot pay).
        address safe2 = _createWallet(6);
        _agentExecute(
            safe2,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(pullVault), 1000 ether)
        );
        assertEq(_spent(safe2), POLYDASH_CAP);
        _agentExecute(
            safe2,
            address(polydash),
            0,
            abi.encodeWithSignature("decreaseAllowance(address,uint256)", address(pullVault), 400 ether)
        );
        assertEq(_spent(safe2), POLYDASH_CAP, "decreaseAllowance was charged");
        (uint256 prepaid,) = module.prepaidAllowance(safe2, agentKey, address(polydash), address(pullVault));
        assertEq(prepaid, 600 ether, "pre-payment did not shrink with the allowance");
        assertEq(polydash.allowance(safe2, address(pullVault)), 600 ether);
        _agentExecute(safe2, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 600 ether));
        assertEq(_spent(safe2), POLYDASH_CAP, "reduced pull was double-charged");
        assertEq(pullVault.totalDeposited(), 600 ether);
        assertEq(polydash.balanceOf(address(pullVault)), 600 ether);
        // Allowance exhausted: a further deposit fails at the token.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.ModuleCallFailed.selector);
        module.execute(
            safe2, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 600 ether), EnumOperationV2.Call
        );
        assertEq(pullVault.totalDeposited(), 600 ether);
    }

    // ============ M-01: permissionless factory ============

    /// @notice A stranger cannot create a wallet for the owner — neither
    ///         the preset flow nor the custom-policy flow. This closes the
    ///         front-running vector: an attacker can no longer create the
    ///         counterfactual wallet first with their own agent/backup key.
    function testM01_StrangerCannotCreateWalletForOwner() public {
        address[] memory allowed = new address[](1);
        allowed[0] = recipient;
        vm.prank(stranger);
        vm.expectRevert(PolypadWalletFactoryV2.NotOwner.selector);
        factory.createWallet(owner, backup, agentKey, 1_000_000, allowed, 11);

        vm.prank(stranger);
        vm.expectRevert(PolypadWalletFactoryV2.NotOwner.selector);
        factory.createWalletCustom(owner, backup, agentKey, _policyForOwner(12), 12);
    }

    /// @notice The owner CAN create their own wallet, and the policy the
    ///         owner chose is the one installed (agent key, cap, backup).
    function testM01_OwnerCanCreateOwnWallet() public {
        vm.prank(owner);
        address safe = factory.createWalletCustom(owner, backup, agentKey, _policyForOwner(13), 13);
        assertGt(safe.code.length, 0, "wallet was not deployed");
        (,,,, bool exists) = module.policies(safe, agentKey);
        assertTrue(exists, "owner's policy was not installed");
        assertEq(module.agentKeyOf(safe), agentKey);
        assertEq(module.backupKey(safe), backup);
        (uint256 daily) = module.tokenCaps(safe, agentKey, address(polydash));
        assertEq(daily, POLYDASH_CAP);
    }

    /// @notice Front-run with the owner's exact policy and salt: the
    ///         stranger's attempt reverts, and the owner can still create
    ///         with that salt afterwards — the counterfactual address was
    ///         never stolen.
    function testM01_FrontRunWithSameSaltCannotStealCounterfactual() public {
        vm.prank(stranger);
        vm.expectRevert(PolypadWalletFactoryV2.NotOwner.selector);
        factory.createWalletCustom(owner, backup, agentKey, _policyForOwner(14), 14);

        vm.prank(owner);
        address safe = factory.createWalletCustom(owner, backup, agentKey, _policyForOwner(14), 14);
        assertGt(safe.code.length, 0, "owner could not create after the blocked front-run");
        (,,,, bool exists) = module.policies(safe, agentKey);
        assertTrue(exists, "policy missing on the owner's wallet");
    }

    // ============ M-02: paymaster caps inside one bundle ============

    /// @notice Positive case: a bundle of sponsored ops that fits within
    ///         BOTH caps executes fully — 3 wallets x 1 op, each under its
    ///         per-wallet cap, total under the global cap.
    function testM02_MultiOpBundleWithinCaps_Succeeds() public {
        uint256 n = 3;
        PackedUserOperation[] memory ops = new PackedUserOperation[](n);
        address[] memory wallets = new address[](n);
        for (uint256 i = 0; i < n; i++) {
            wallets[i] = _createWallet(20 + i);
            ops[i] = _sponsoredAgentOp(wallets[i], entryPoint.getNonce(wallets[i], 0));
        }
        uint256 recipientBefore = token.balanceOf(recipient);
        _handleOps(ops);
        assertEq(token.balanceOf(recipient) - recipientBefore, n * 1 ether, "not all ops executed");
        for (uint256 i = 0; i < n; i++) {
            assertLe(paymaster.spentDaily(wallets[i], _day()), paymaster.perWalletDailyCap());
        }
        assertLe(paymaster.spentGlobalDaily(_day()), paymaster.globalDailyCap());
        assertGt(paymaster.spentGlobalDaily(_day()), 0, "postOp charged nothing");
    }

    /// @notice Attack case: k sponsored ops from ONE wallet in ONE bundle,
    ///         where the sum of actual costs exceeds the per-wallet cap
    ///         while each op's maxCost is under it. The bundle must revert
    ///         at validation (cumulative maxCost reservations cross the
    ///         cap) and no op executes — spent stays 0.
    function testM02_PerWalletCapHoldsInOneBundle() public {
        // Probe the per-op actual cost with a 2-wallet bundle (a 2-op
        // bundle from one wallet would itself fail validation now).
        PackedUserOperation[] memory pOps = new PackedUserOperation[](2);
        address[] memory probeWallets = new address[](2);
        for (uint256 i = 0; i < 2; i++) {
            probeWallets[i] = _createWallet(30 + i);
            pOps[i] = _sponsoredAgentOp(probeWallets[i], entryPoint.getNonce(probeWallets[i], 0));
        }
        _handleOps(pOps);
        uint256 actualPerOp = paymaster.spentGlobalDaily(_day()) / 2;
        assertGt(actualPerOp, 0);

        vm.warp(block.timestamp + 1 days);

        address safe = _createWallet(32);
        uint256 cap = paymaster.perWalletDailyCap();
        uint256 k = cap / actualPerOp + 2;
        assertLe(k, 12, "probe implies too many ops; retune gas limits");
        PackedUserOperation[] memory ops = new PackedUserOperation[](k);
        uint256 nonce = entryPoint.getNonce(safe, 0);
        for (uint256 i = 0; i < k; i++) {
            ops[i] = _sponsoredAgentOp(safe, nonce + i);
        }
        uint256 recipientBefore = token.balanceOf(recipient);
        vm.expectRevert(); // validation fails once reservations cross the cap
        _handleOps(ops);
        assertEq(token.balanceOf(recipient), recipientBefore, "ops executed past the cap");
        assertEq(paymaster.spentDaily(safe, _day()), 0, "reverted bundle left a reservation behind");
    }
}
