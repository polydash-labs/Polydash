// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice AUDIT (in-house agent audit team, Nov 22 2026) — NEW file, v2.
///         M3 PULL-PATTERN exploit attempt: the session-key module only
///         accounts for token movement it can SEE in calldata — direct
///         ERC20 transfer / transferFrom / approve, plus ETH value. A call
///         to an allowlisted contract that PULLS tokens from the Safe via
///         transferFrom (AgentRegistry.registerAgent pulls 1,000 POLYDASH;
///         any vault/router/deposit does the same) is charged ZERO, because
///         its selector is none of the three the module parses.
///         The only thing standing between the agent key and the pull is
///         the Safe's ERC20 ALLOWANCE to that contract — and allowances
///         granted by the OWNER via direct Safe transactions never pass
///         through the module at all.
///         Tests run on LOCAL deployments (no mainnet tx, no fork needed):
///         AgentRegistry + a mock POLYDASH from this repo, funded with
///         cheatcodes. SpendVault does NOT exist anywhere in this repo
///         (grep: src/, test/, script/ all empty), so it could not be
///         tested — see the report.
///         FIX (Nov 22, H-01): balance-delta accounting in _execute —
///         the module snapshots the Safe's balances of the key's capped
///         tokens before the call and charges any decrease not already
///         pre-charged. The repro tests below now assert the FIXED
///         behavior (pulls bind to the cap). The original exploit PoCs
///         are preserved in git history (commit 639529b) and in Warden's
///         report. One repro is deliberately UNFIXED and now documents
///         the known residual: a pull of a token with NO cap set is not
///         delta-tracked (see its docstring).
import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {Enum} from "safe-contracts/contracts/common/Enum.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @dev Minimal AgentRegistry interface (the real contract is
///      `pragma solidity 0.8.24` EXACT, which cannot share a compilation
///      unit with the ^0.8.28 account-abstraction imports pulled in by the
///      4337 module — so the real artifact is deployed via deployCode
///      below instead of importing its source).
interface IAgentRegistryAudit {
    function registerAgent(string calldata name, address wallet, address agentAccount)
        external
        returns (uint256 agentId);
    function unregisterAgent(uint256 agentId) external;
    function agentIdByWallet(address wallet) external view returns (uint256);
}

contract MockIdentityRegistryPull {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

/// @notice Generic pull-pattern contract: deposit() pulls `amount` of the
///         token from the caller via transferFrom. Same shape as a DEX
///         router swap, a vault deposit, or a lending-pool supply.
contract MockPullVault {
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

contract AuditV2PullPatternTest is Test {
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockIdentityRegistryPull internal identity;

    address internal constant MOCK_ENTRYPOINT = address(0x0000000071727De22E5E9d8BAf0edAc6f37da032);
    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    address internal owner;
    address internal backup = makeAddr("backup");
    address internal agentKey = makeAddr("agent");
    address internal recipient = makeAddr("recipient");

    MockERC20 internal polydash;
    IAgentRegistryAudit internal registry;
    MockPullVault internal pullVault;

    uint256 internal constant SAFE_POLYDASH = 100_000 ether;
    uint256 internal constant POLYDASH_CAP = 1000 ether; // one bond / day

    function setUp() public {
        owner = vm.addr(ownerPk);
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(MOCK_ENTRYPOINT, address(module));
        identity = new MockIdentityRegistryPull();
        PolypadPaymaster placeholder = new PolypadPaymaster(MOCK_ENTRYPOINT, address(this));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            USDG,
            address(placeholder)
        );
        paymaster = new PolypadPaymaster(MOCK_ENTRYPOINT, address(factory));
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
        polydash = new MockERC20("POLYDASH", "PDASH", 0);
        // Real AgentRegistry bytecode (artifact compiled from
        // src/agent/AgentRegistry.sol), deployed via deployCode so the
        // exact-0.8.24 pragma does not clash with this file's ^0.8.28
        // transitive imports.
        registry =
            IAgentRegistryAudit(deployCode("AgentRegistry.sol:AgentRegistry", abi.encode(address(polydash), owner)));
        pullVault = new MockPullVault(polydash);
    }

    // ---- Helpers ----

    /// @notice Wallet WITH a POLYDASH daily cap of 1,000 (one bond) and
    ///         AgentRegistry + PullVault allowlisted.
    function _createWallet(uint256 saltNonce) internal returns (address safe) {
        address[] memory tokens = new address[](3);
        tokens[0] = USDG;
        tokens[1] = address(polydash);
        tokens[2] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](3);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(POLYDASH_CAP);
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(2 ether);
        address[] memory allowed = new address[](4);
        allowed[0] = address(polydash);
        allowed[1] = address(registry);
        allowed[2] = address(pullVault);
        allowed[3] = recipient;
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
    }

    /// @notice Wallet with NO POLYDASH cap at all (cap 0 = "not allowed").
    function _createWalletNoPolydashCap(uint256 saltNonce) internal returns (address safe) {
        address[] memory tokens = new address[](2);
        tokens[0] = USDG;
        tokens[1] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](2);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(2 ether);
        address[] memory allowed = new address[](4);
        allowed[0] = address(polydash);
        allowed[1] = address(registry);
        allowed[2] = address(pullVault);
        allowed[3] = recipient;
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
    }

    /// @notice Owner grants an allowance via a DIRECT Safe transaction
    ///         (bypasses the module entirely — owner txs don't go through it).
    function _ownerApprove(address safe, address token, address spender, uint256 amount) internal {
        Safe s = Safe(payable(safe));
        bytes memory data = abi.encodeWithSignature("approve(address,uint256)", spender, amount);
        bytes32 txHash = s.getTransactionHash(
            token, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce()
        );
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(token, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner approve failed");
    }

    function _agentExecute(address safe, address to, uint256 value, bytes memory data) internal {
        vm.prank(agentKey);
        module.execute(safe, to, value, data, EnumOperationV2.Call);
    }

    function _agentRegister(address safe, string memory name, address wallet) internal returns (uint256 agentId) {
        // registerAgent returns the id; capture it via a static-style call
        // is not possible through the module, so read agentIdByWallet after.
        _agentExecute(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature("registerAgent(string,address,address)", name, wallet, address(0))
        );
        agentId = registry.agentIdByWallet(wallet);
        require(agentId != 0, "registration did not land");
    }

    function _spent(address safe) internal view returns (uint256) {
        (uint256 spent,) = module.getSpent(safe, agentKey, address(polydash));
        return spent;
    }

    // ---- Control A: no pre-existing allowance -> drain bounded by cap ----

    function testControl_NoPreExistingAllowance_DrainBoundedByCap() public {
        address safe = _createWallet(1);
        // Agent approves the registry for exactly one bond: charged 1,000.
        _agentExecute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1000 ether)
        );
        assertEq(_spent(safe), 1000 ether);
        // One registration pulls the bond.
        address attacker1 = makeAddr("attacker1");
        _agentRegister(safe, "agent-one", attacker1);
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
        assertEq(_spent(safe), 1000 ether);
        // Allowance exhausted: a second registration reverts.
        address attacker2 = makeAddr("attacker2");
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.ModuleCallFailed.selector);
        module.execute(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature("registerAgent(string,address,address)", "agent-two", attacker2, address(0)),
            EnumOperationV2.Call
        );
        // And no further approval is possible: already at the daily cap.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1),
            EnumOperationV2.Call
        );
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - 1000 ether);
    }

    // ---- REPRO B (now FIXED): owner pre-approved (max) -> pull binds to the cap ----

    /// @notice FIXED H-01: the owner once approved the registry with a max
    ///         allowance via a direct Safe tx (the realistic case:
    ///         registering the wallet's own agent, or a max approval for
    ///         convenience). The agent key registers ONE wallet (one bond =
    ///         the full 1,000/day cap): spent == 1,000, registry holds the
    ///         bond. A SECOND registration must revert CapExceeded — the
    ///         pull is now charged by the balance-delta accounting, so the
    ///         30-wallet drain of the original PoC is impossible.
    function testRepro_PreExistingAllowance_FullDrainZeroCapCharged() public {
        address safe = _createWallet(1);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        assertEq(polydash.allowance(safe, address(registry)), type(uint256).max);

        // First registration: one bond, fully charged against the cap.
        address wallet1 = makeAddr("drain-wallet-0");
        uint256 id1 = _agentRegister(safe, "drain-0", wallet1);
        assertEq(_spent(safe), POLYDASH_CAP, "FIX FAILED: pull was not charged");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - 1000 ether);

        // Second registration: the delta would push spent past the cap.
        address wallet2 = makeAddr("drain-wallet-1");
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature("registerAgent(string,address,address)", "drain-1", wallet2, address(0)),
            EnumOperationV2.Call
        );
        assertEq(_spent(safe), POLYDASH_CAP);
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - 1000 ether);
        emit log_named_uint("bonds the agent could register in one day", 1);
        emit log_named_uint("stated daily cap (POLYDASH)", POLYDASH_CAP);
        emit log_named_uint("cap actually charged (POLYDASH)", _spent(safe));

        // The ONE bond that did move is still attacker-extractable (the
        // first registration is legitimate movement within the cap).
        vm.prank(wallet1);
        registry.unregisterAgent(id1);
        assertEq(polydash.balanceOf(wallet1), 1000 ether);
        assertEq(polydash.balanceOf(address(registry)), 0);
    }

    // ---- REPRO C: cap 0 ("not allowed") — KNOWN RESIDUAL, deliberately not fixed in this round ----

    /// @notice KNOWN RESIDUAL (H-01, deliberately unfixed): the wallet has
    ///         NO POLYDASH cap at all, so the module's own docs say
    ///         POLYDASH is "not allowed" — yet with a pre-existing owner
    ///         allowance the agent drains 10,000 POLYDASH with zero cap
    ///         charged. The delta accounting only tracks tokens WITH a cap
    ///         set (it cannot enumerate the Safe's holdings), so an uncapped
    ///         token is invisible to it. The agent cannot even approve (that
    ///         WOULD be charged), but it does not need to.
    ///         Mitigation is operational, not code, in this round: the owner
    ///         must not grant allowances to allowlisted pull-targets for
    ///         tokens without caps. Full closure needs Warden's option (b)
    ///         — default-deny unknown selectors per target — a product/UX
    ///         decision for Jon, not taken here. This test documents the
    ///         residual and must be revisited if option (b) is adopted.
    function testRepro_NoPolydashCap_StillDrainsWithPreExistingAllowance() public {
        address safe = _createWalletNoPolydashCap(1);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);

        // The agent cannot approve POLYDASH itself (cap 0): correctly blocked.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1),
            EnumOperationV2.Call
        );

        // ...but the pull needs no approval from the agent at all.
        uint256 n = 10;
        for (uint256 i = 0; i < n; i++) {
            address w = makeAddr(string.concat("nocap-wallet-", vm.toString(i)));
            _agentRegister(safe, string.concat("nocap-", vm.toString(i)), w);
        }
        assertEq(polydash.balanceOf(address(registry)), n * 1000 ether);
        assertEq(_spent(safe), 0);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - n * 1000 ether);
    }

    // ---- REPRO D (now FIXED): the hole generalizes to any pull-pattern contract ----

    /// @notice FIXED H-01 (generalization): a generic vault whose deposit()
    ///         pulls via transferFrom. With a pre-existing owner allowance
    ///         (same shape as a DEX-router approval), a 5,000 POLYDASH
    ///         deposit now reverts CapExceeded (cap is 1,000); a 1,000
    ///         deposit succeeds and charges the full cap; a second 1,000
    ///         deposit reverts. The vulnerable primitive was "allowlisted
    ///         contract + pre-existing allowance", not AgentRegistry
    ///         specifically — the delta accounting closes it for capped
    ///         tokens regardless of the pull contract.
    function testRepro_GenericPullVault_DrainsWithPreExistingAllowance() public {
        address safe = _createWallet(1);
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);
        // Oversized pull: reverts against the cap.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 5000 ether), EnumOperationV2.Call
        );
        assertEq(pullVault.totalDeposited(), 0);
        assertEq(_spent(safe), 0);
        // One cap-sized pull: succeeds, fully charged.
        _agentExecute(safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1000 ether));
        assertEq(_spent(safe), POLYDASH_CAP, "FIX FAILED: pull was not charged");
        assertEq(pullVault.totalDeposited(), 1000 ether);
        assertEq(polydash.balanceOf(address(pullVault)), 1000 ether);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - 1000 ether);
        // Second pull: cap exhausted, reverts.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1000 ether), EnumOperationV2.Call
        );
        assertEq(pullVault.totalDeposited(), 1000 ether);
    }

    /// @notice Control: without a pre-existing allowance the generic pull
    ///         also fails (allowance 0) — the allowance is the whole ballgame.
    function testControl_GenericPullVaultFailsWithoutAllowance() public {
        address safe = _createWallet(1);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.ModuleCallFailed.selector);
        module.execute(
            safe, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 5000 ether), EnumOperationV2.Call
        );
        assertEq(polydash.balanceOf(address(pullVault)), 0);
    }
}
