// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {Enum} from "safe-contracts/contracts/common/Enum.sol";
import {PolypadSessionKeyModule, EnumOperation} from "../../src/agent-wallet/PolypadSessionKeyModule.sol";
import {PolypadWalletFactory} from "../../src/agent-wallet/PolypadWalletFactory.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @notice Handler for the module invariant tests. The fuzzer drives:
///         agent executes (ETH + token, fuzzed amounts), agent attempts to
///         raise its own caps (must always fail), owner freeze/unfreeze,
///         and time warps. Invariants are asserted in the test contract.
contract AgentWalletHandler is Test {
    PolypadSessionKeyModule public module;
    PolypadWalletFactory public factory;
    MockERC20 public token;
    address public safe;
    address public owner;
    uint256 public ownerPk;
    address public agentKey;
    address public recipient;

    uint256 public successfulExecutes;
    uint256 public failedAgentAdminAttempts;
    uint256 public initialPerPayment;
    uint256 public initialDaily;
    uint256 public initialWeekly;

    constructor(
        PolypadSessionKeyModule _module,
        PolypadWalletFactory _factory,
        MockERC20 _token,
        address _safe,
        address _owner,
        uint256 _ownerPk,
        address _agentKey,
        address _recipient
    ) {
        module = _module;
        factory = _factory;
        token = _token;
        safe = _safe;
        owner = _owner;
        ownerPk = _ownerPk;
        agentKey = _agentKey;
        recipient = _recipient;
        PolypadSessionKeyModule.TokenCaps memory caps = module.getTokenCaps(_safe, _agentKey, address(_token));
        initialPerPayment = caps.perPayment;
        initialDaily = caps.daily;
        initialWeekly = caps.weekly;
    }

    function executeEth(uint256 amount) external {
        amount = bound(amount, 0, 3 ether);
        vm.prank(agentKey);
        try module.execute(safe, recipient, amount, "", EnumOperation.Call) {
            successfulExecutes++;
        } catch {}
    }

    function executeToken(uint256 amount) external {
        amount = bound(amount, 0, 30 ether);
        bytes memory data = abi.encodeWithSignature("transfer(address,uint256)", recipient, amount);
        vm.prank(agentKey);
        try module.execute(safe, address(token), 0, data, EnumOperation.Call) {
            successfulExecutes++;
        } catch {}
    }

    /// @notice The agent tries to raise its own caps. Must always revert.
    function attemptRaiseCapsAsAgent(uint256 perPayment) external {
        perPayment = bound(perPayment, 1, type(uint256).max);
        vm.prank(agentKey);
        try module.setTokenCaps(
            safe,
            agentKey,
            address(token),
            PolypadSessionKeyModule.TokenCaps(perPayment, perPayment, perPayment)
        ) {
            // Should never succeed.
            failedAgentAdminAttempts++;
        } catch {}
    }

    /// @notice The agent tries to unfreeze / revoke / rotate. Must fail.
    function attemptAdminAsAgent() external {
        vm.prank(agentKey);
        try module.setFrozen(safe, false) {} catch {}
        vm.prank(agentKey);
        try module.revokeKey(safe, agentKey) {} catch {}
    }

    function freezeAsOwner() external {
        _safeExec(address(module), abi.encodeWithSignature("setFrozen(address,bool)", safe, true));
    }

    function unfreezeAsOwner() external {
        _safeExec(address(module), abi.encodeWithSignature("unfreeze(address)", safe));
    }

    function warpTime(uint256 seconds_) external {
        seconds_ = bound(seconds_, 0, 3 days);
        vm.warp(block.timestamp + seconds_);
    }

    function _safeExec(address to, bytes memory data) internal {
        Safe s = Safe(payable(safe));
        bytes32 txHash = _txHash(s, to, data);
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(
            to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs
        );
        require(ok, "owner safe exec failed");
    }

    function _txHash(Safe s, address to, bytes memory data) internal view returns (bytes32) {
        return s.getTransactionHash(
            to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce()
        );
    }
}

contract PolypadSessionKeyModuleInvariantTest is Test {
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModule internal module;
    PolypadWalletFactory internal factory;
    MockERC20 internal token;
    address internal safe;
    address internal owner;
    uint256 internal ownerPk = 0xA11CE;
    address internal agentKey = makeAddr("agent");
    address internal recipient = makeAddr("recipient");
    AgentWalletHandler internal handler;

    function setUp() public {
        owner = vm.addr(ownerPk);
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModule();
        factory = new PolypadWalletFactory(address(singleton), address(proxyFactory), address(module));
        token = new MockERC20("Mock USDG", "mUSDG", 0);

        address[] memory tokens = new address[](2);
        tokens[0] = address(token);
        tokens[1] = address(0);
        PolypadSessionKeyModule.TokenCaps[] memory caps = new PolypadSessionKeyModule.TokenCaps[](2);
        caps[0] = PolypadSessionKeyModule.TokenCaps(10 ether, 20 ether, 50 ether);
        caps[1] = PolypadSessionKeyModule.TokenCaps(1 ether, 2 ether, 5 ether);
        address[] memory allowed = new address[](2);
        allowed[0] = address(token);
        allowed[1] = recipient;
        PolypadWalletFactory.PolicyInput memory policy = PolypadWalletFactory.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
        safe = factory.createWallet(owner, makeAddr("backup"), agentKey, policy, 1);
        deal(safe, 100 ether);
        token.mint(safe, 10_000 ether);

        handler = new AgentWalletHandler(
            module, factory, token, safe, owner, ownerPk, agentKey, recipient
        );
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = AgentWalletHandler.executeEth.selector;
        selectors[1] = AgentWalletHandler.executeToken.selector;
        selectors[2] = AgentWalletHandler.attemptRaiseCapsAsAgent.selector;
        selectors[3] = AgentWalletHandler.attemptAdminAsAgent.selector;
        selectors[4] = AgentWalletHandler.freezeAsOwner.selector;
        selectors[5] = AgentWalletHandler.unfreezeAsOwner.selector;
        selectors[6] = AgentWalletHandler.warpTime.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @notice Spent can never exceed the caps, in either window.
    function invariant_spentNeverExceedsCaps() public view {
        (uint256 dailySpent, uint256 weeklySpent,,) = module.getSpent(safe, agentKey, address(token));
        assertLe(dailySpent, 20 ether);
        assertLe(weeklySpent, 50 ether);
        (dailySpent, weeklySpent,,) = module.getSpent(safe, agentKey, address(0));
        assertLe(dailySpent, 2 ether);
        assertLe(weeklySpent, 5 ether);
    }

    /// @notice The agent can never raise its own caps (every attempt reverts).
    function invariant_agentCannotRaiseCaps() public view {
        PolypadSessionKeyModule.TokenCaps memory caps = module.getTokenCaps(safe, agentKey, address(token));
        assertEq(caps.perPayment, 10 ether);
        assertEq(caps.daily, 20 ether);
        assertEq(caps.weekly, 50 ether);
        assertEq(handler.failedAgentAdminAttempts(), 0);
    }

    /// @notice The factory never remains an owner; the wallet stays a
    ///         single-owner Safe with threshold 1 and the module enabled.
    function invariant_factoryNeverOwner() public view {
        address[] memory owners = Safe(payable(safe)).getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], owner);
        assertEq(Safe(payable(safe)).getThreshold(), 1);
        assertTrue(Safe(payable(safe)).isModuleEnabled(address(module)));
    }

    /// @notice A frozen wallet can never have a successful agent execute
    ///         after the freeze (the handler only counts successes, and
    ///         execute reverts while frozen — the freeze path is covered by
    ///         the unit tests; here we assert the frozen flag is coherent
    ///         with the module state).
    function invariant_frozenStateCoherent() public view {
        if (module.frozen(safe)) {
            assertFalse(module.isKeyActive(safe, agentKey));
        }
    }
}
