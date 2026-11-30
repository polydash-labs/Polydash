// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice FIX ROUND PHASE 2 (Mason, Nov 22 2026) — regression tests for
///         Warden's Phase 2 re-review findings (final report, Nov 22):
///         L-06 duplicate policyTokens double-charge (rotateKey dedupe),
///         I-04 Executed event under-reports pulls (new DeltaCharged
///         event), I-05 paymaster NatSpec AA33 vs AA36 (doc only, no test).
///         Warden's L-06 repro test (WardenPhase2.t.sol, untracked) was
///         reworked alongside to assert the FIXED behavior, same as the
///         H-01 round: the original PoC is preserved in Warden's Phase 2
///         report at hidden_files/team/audit/2026-11-22-final.md.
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

interface IAgentRegistryP2 {
    function registerAgent(string calldata name, address wallet, address agentAccount)
        external
        returns (uint256 agentId);
    function unregisterAgent(uint256 agentId) external;
    function agentIdByWallet(address wallet) external view returns (uint256);
}

contract MockIdentityRegistryP2 {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

/// @notice MockERC20 plus increase/decreaseAllowance (OpenZeppelin v5
///         removed them): the module supports the two selectors.
contract MockERC20AllowancesP2 is MockERC20 {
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
contract MockPullVaultP2 {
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

contract FixRoundPhase2Test is Test {
    EntryPoint internal entryPoint;
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockIdentityRegistryP2 internal identity;

    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E17;
    address internal owner;
    address internal agentKey;
    address internal keyB = makeAddr("keyB-p2");
    address internal backup = makeAddr("backup");
    address internal recipient = makeAddr("recipient");

    MockERC20AllowancesP2 internal polydash;
    MockERC20 internal token;
    IAgentRegistryP2 internal registry;
    MockPullVaultP2 internal pullVault;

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
        identity = new MockIdentityRegistryP2();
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
        polydash = new MockERC20AllowancesP2("POLYDASH", "PDASH", 0);
        token = new MockERC20("Token", "TKN", 0);
        registry = IAgentRegistryP2(deployCode("AgentRegistry.sol:AgentRegistry", abi.encode(address(polydash), owner)));
        pullVault = new MockPullVaultP2(polydash);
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

    function _agentExecute(address safe, address to, uint256 value, bytes memory data) internal {
        _agentExecAs(safe, agentKey, to, value, data);
    }

    function _spent(address safe, address key) internal view returns (uint256) {
        (uint256 spent,) = module.getSpent(safe, key, address(polydash));
        return spent;
    }

    /// @notice Warden's L-06 setup: keyB already has a POLYDASH cap set by
    ///         direct Safe tx (caps, but no policy), then the live key is
    ///         rotated to keyB. Returns the rotated wallet.
    function _rotatedWallet(uint256 saltNonce) internal returns (address safe) {
        safe = _createWallet(saltNonce);
        _ownerSafeCall(
            safe,
            address(module),
            abi.encodeCall(
                module.setTokenCaps, (safe, keyB, address(polydash), PolypadSessionKeyModuleV2.DailyCap(POLYDASH_CAP))
            )
        );
        _ownerSafeCall(safe, address(module), abi.encodeCall(module.rotateKey, (safe, agentKey, keyB)));
    }

    // ============ L-06: duplicate policyTokens double-charge ============

    /// @notice After the fix, rotating to a key that already has a cap
    ///         lists each token ONCE: 4 entries, POLYDASH exactly once.
    ///         Pre-fix this produced 5 entries with POLYDASH twice.
    function testP2_L06_RotateKeyDedupesPolicyTokens() public {
        address safe = _rotatedWallet(60);
        address[] memory toks = module.getPolicyTokens(safe, keyB);
        assertEq(toks.length, 4, "rotation duplicated a token entry");
        uint256 pdCount;
        for (uint256 i = 0; i < toks.length; i++) {
            if (toks[i] == address(polydash)) pdCount++;
        }
        assertEq(pdCount, 1, "POLYDASH listed more than once");
        assertEq(module.agentKeyOf(safe), keyB, "rotation did not move the agent key");
        (,,,, bool oldExists) = module.policies(safe, agentKey);
        assertFalse(oldExists, "old key policy was not deleted");
        assertEq(module.getTokenCaps(safe, keyB, address(polydash)).daily, POLYDASH_CAP);
    }

    /// @notice The pull itself is charged exactly once after the rotation:
    ///         a 400 pull charges 400 (pre-fix: 800), and a further 200
    ///         pull succeeds (pre-fix: reverted CapExceeded at 800 + 400).
    function testP2_L06_PullChargedOnceAfterRotation() public {
        address safe = _rotatedWallet(61);
        _ownerApprove(safe, address(polydash), address(pullVault), type(uint256).max);

        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 400 ether));
        assertEq(_spent(safe, keyB), 400 ether, "pull was double-charged after rotation");
        assertEq(pullVault.totalDeposited(), 400 ether);

        _agentExecAs(safe, keyB, address(pullVault), 0, abi.encodeWithSignature("deposit(uint256)", 200 ether));
        assertEq(_spent(safe, keyB), 600 ether, "second pull was mis-charged");
        assertEq(pullVault.totalDeposited(), 600 ether);
        assertEq(polydash.balanceOf(safe), SAFE_POLYDASH - 600 ether);
    }

    // ============ I-04: Executed event under-reports pulls ============

    /// @notice A delta-charged pull now emits DeltaCharged with the net
    ///         charged amount, so event readers see the movement the
    ///         Executed event misses (it still reports token=0, amount=0
    ///         for a pull — that event is unchanged by design).
    function testP2_I04_DeltaChargedEventEmitted() public {
        address safe = _createWallet(62);
        _ownerApprove(safe, address(polydash), address(registry), type(uint256).max);
        vm.recordLogs();
        _agentExecute(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature(
                "registerAgent(string,address,address)", "p2-i04", makeAddr("p2-i04-wallet"), address(0)
            )
        );
        assertEq(_spent(safe, agentKey), POLYDASH_CAP, "pull was not charged");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 deltaSig = keccak256("DeltaCharged(address,address,address,uint256)");
        bool found;
        uint256 evtAmount;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(module) && logs[i].topics.length > 0 && logs[i].topics[0] == deltaSig) {
                assertEq(address(uint160(uint256(logs[i].topics[1]))), safe, "DeltaCharged safe mismatch");
                assertEq(address(uint160(uint256(logs[i].topics[2]))), agentKey, "DeltaCharged key mismatch");
                assertEq(address(uint160(uint256(logs[i].topics[3]))), address(polydash), "DeltaCharged token mismatch");
                evtAmount = abi.decode(logs[i].data, (uint256));
                found = true;
            }
        }
        assertTrue(found, "no DeltaCharged event emitted for the pull");
        assertEq(evtAmount, 1000 ether, "DeltaCharged amount is not the pulled amount");
    }

    /// @notice A pull fully covered by a same-day pre-payment emits NO
    ///         DeltaCharged event: the movement was already reported by
    ///         the approve call's Executed event, so totals do not
    ///         double-count.
    function testP2_I04_PrepaidPullEmitsNoDeltaCharged() public {
        address safe = _createWallet(63);
        _agentExecute(
            safe,
            address(polydash),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(registry), 1000 ether)
        );
        assertEq(_spent(safe, agentKey), POLYDASH_CAP, "approve was not charged");
        vm.recordLogs();
        _agentExecute(
            safe,
            address(registry),
            0,
            abi.encodeWithSignature(
                "registerAgent(string,address,address)", "p2-i04-pre", makeAddr("p2-i04-pre-wallet"), address(0)
            )
        );
        assertEq(_spent(safe, agentKey), POLYDASH_CAP, "pre-paid pull was double-charged");
        assertEq(polydash.balanceOf(address(registry)), 1000 ether);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 deltaSig = keccak256("DeltaCharged(address,address,address,uint256)");
        for (uint256 i = 0; i < logs.length; i++) {
            assertFalse(
                logs[i].emitter == address(module) && logs[i].topics.length > 0 && logs[i].topics[0] == deltaSig,
                "DeltaCharged emitted for a fully pre-paid pull"
            );
        }
    }
}
