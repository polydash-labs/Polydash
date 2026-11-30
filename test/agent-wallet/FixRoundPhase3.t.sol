// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice FIX ROUND PHASE 3 (Mason, Nov 22 2026) — regression tests for
///         Warden's Phase 3 re-review findings (report
///         hidden_files/team/audit/2026-11-22-phase3.md):
///         I-06 rotation overwrites the new key's own cap values (skip the
///         value copy for tokens the new key already has a cap for),
///         I-05 paymaster NatSpec AA33 vs AA36 (doc only, no test — the
///         NatSpec now states both cases per Warden's recommended
///         correction). Warden's I-06 repro tests (WardenPhase3.t.sol,
///         untracked) assert the same behavior independently; the original
///         PoC is preserved in Warden's Phase 3 report.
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

interface IAgentRegistryP3 {
    function registerAgent(string calldata name, address wallet, address agentAccount)
        external
        returns (uint256 agentId);
    function unregisterAgent(uint256 agentId) external;
    function agentIdByWallet(address wallet) external view returns (uint256);
}

contract MockIdentityRegistryP3 {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

/// @notice MockERC20 plus increase/decreaseAllowance (OpenZeppelin v5
///         removed them): the module supports the two selectors.
contract MockERC20AllowancesP3 is MockERC20 {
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
contract MockPullVaultP3 {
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

contract FixRoundPhase3Test is Test {
    EntryPoint internal entryPoint;
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockIdentityRegistryP3 internal identity;

    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E17;
    address internal owner;
    address internal agentKey;
    address internal keyB = makeAddr("keyB-p3");
    address internal backup = makeAddr("backup");
    address internal recipient = makeAddr("recipient");

    MockERC20AllowancesP3 internal polydash;
    MockERC20 internal token;
    IAgentRegistryP3 internal registry;
    MockPullVaultP3 internal pullVault;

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
        identity = new MockIdentityRegistryP3();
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
        polydash = new MockERC20AllowancesP3("POLYDASH", "PDASH", 0);
        token = new MockERC20("Token", "TKN", 0);
        registry = IAgentRegistryP3(deployCode("AgentRegistry.sol:AgentRegistry", abi.encode(address(polydash), owner)));
        pullVault = new MockPullVaultP3(polydash);
        deal(address(paymaster), 0.01 ether);
        paymaster.depositToEntryPoint(0.01 ether);
        paymaster.setActive(true);
    }

    // ---- Shared helpers ----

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

    /// @notice Any owner call via a DIRECT Safe transaction (bypasses the
    ///         module entirely — owner txs don't go through it).
    function _ownerSafeCall(address safe, address to, bytes memory data) internal {
        Safe s = Safe(payable(safe));
        bytes32 txHash =
            s.getTransactionHash(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce());
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner Safe call failed");
    }

    /// @notice Owner grants an allowance via a DIRECT Safe transaction.
    function _ownerApprove(address safe, address tokenAddr, address spender, uint256 amount) internal {
        _ownerSafeCall(safe, tokenAddr, abi.encodeWithSignature("approve(address,uint256)", spender, amount));
    }

    function _agentExecAs(address safe, address key, address to, uint256 value, bytes memory data) internal {
        vm.prank(key);
        module.execute(safe, to, value, data, EnumOperationV2.Call);
    }

    function _spent(address safe, address key) internal view returns (uint256) {
        (uint256 spent,) = module.getSpent(safe, key, address(polydash));
        return spent;
    }

    /// @notice keyB already has a POLYDASH cap of `cap` set by direct Safe
    ///         tx (caps, but no policy), then the live key is rotated to
    ///         keyB. Returns the rotated wallet.
    function _rotatedWalletWithCap(uint256 saltNonce, uint256 cap) internal returns (address safe) {
        safe = _createWallet(saltNonce);
        _ownerSafeCall(
            safe,
            address(module),
            abi.encodeCall(
                module.setTokenCaps, (safe, keyB, address(polydash), PolypadSessionKeyModuleV2.DailyCap(cap))
            )
        );
        _ownerSafeCall(safe, address(module), abi.encodeCall(module.rotateKey, (safe, agentKey, keyB)));
    }

    // ============ I-06: rotation overwrites the new key's own cap values ============

    /// @notice A direct-set 500 cap on keyB survives rotation at 500
    ///         (pre-fix it became 1,000, the old key's cap): a 600 pull
    ///         reverts CapExceeded, a 400 pull succeeds and is charged 400.
    function testP3_I06_Cap500SurvivesRotation() public {
        address safe = _rotatedWalletWithCap(70, 500 ether);
        assertEq(
            module.getTokenCaps(safe, keyB, address(polydash)).daily, 500 ether, "rotation overwrote keyB's 500 cap"
        );
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);

        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 600 ether));

        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 400 ether));
        assertEq(_spent(safe, keyB), 400 ether, "pull mis-charged after rotation");
        assertEq(pullVault.totalDeposited(), 400 ether);
    }

    /// @notice A direct-set 2,000 cap on keyB survives rotation at 2,000
    ///         (pre-fix it was lowered to 1,000): a 1,500 pull succeeds
    ///         and is charged 1,500.
    function testP3_I06_Cap2000SurvivesRotation() public {
        address safe = _rotatedWalletWithCap(71, 2000 ether);
        assertEq(
            module.getTokenCaps(safe, keyB, address(polydash)).daily, 2000 ether, "rotation overwrote keyB's 2000 cap"
        );
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);

        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 1500 ether));
        assertEq(_spent(safe, keyB), 1500 ether, "pull mis-charged after rotation");
        assertEq(pullVault.totalDeposited(), 1500 ether);
    }

    /// @notice Tokens the new key has no cap for still inherit the old
    ///         key's values (union behavior preserved): TKN 20 ether,
    ///         USDG 100_000_000, ETH 2 ether — while POLYDASH keeps its
    ///         own direct-set 500.
    function testP3_I06_UnsetTokensInheritOldValues() public {
        address safe = _rotatedWalletWithCap(72, 500 ether);
        assertEq(module.getTokenCaps(safe, keyB, address(polydash)).daily, 500 ether, "POLYDASH cap not preserved");
        assertEq(module.getTokenCaps(safe, keyB, USDG).daily, 100_000_000, "USDG cap not inherited");
        assertEq(module.getTokenCaps(safe, keyB, address(token)).daily, 20 ether, "TKN cap not inherited");
        assertEq(module.getTokenCaps(safe, keyB, address(0)).daily, 2 ether, "ETH cap not inherited");
    }

    /// @notice The L-06 dedupe still holds when the value-copy path is
    ///         skipped: after rotation the token list has 4 entries with
    ///         POLYDASH exactly once, a 300 pull is charged 300 (not 600),
    ///         and a further 100 pull succeeds (total 400, inside the
    ///         surviving 500 cap).
    function testP3_I06_DedupeStillHoldsAfterRotation() public {
        address safe = _rotatedWalletWithCap(73, 500 ether);
        address[] memory toks = module.getPolicyTokens(safe, keyB);
        assertEq(toks.length, 4, "rotation duplicated a token entry");
        uint256 pdCount;
        for (uint256 i = 0; i < toks.length; i++) {
            if (toks[i] == address(polydash)) pdCount++;
        }
        assertEq(pdCount, 1, "POLYDASH listed more than once");
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);

        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 300 ether));
        assertEq(_spent(safe, keyB), 300 ether, "pull was double-charged after rotation");

        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 100 ether));
        assertEq(_spent(safe, keyB), 400 ether, "second pull was mis-charged");
        assertEq(pullVault.totalDeposited(), 400 ether);
    }
}
