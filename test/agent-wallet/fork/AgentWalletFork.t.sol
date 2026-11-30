// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PolypadSessionKeyModule, EnumOperation} from "../../../src/agent-wallet/PolypadSessionKeyModule.sol";
import {PolypadWalletFactory} from "../../../src/agent-wallet/PolypadWalletFactory.sol";

/// @notice Fork tests against the LIVE Safe contracts on Robinhood Chain
///         (chain id 4663). Nothing is broadcast; all state changes happen
///         in the local fork only. Run with:
///         FORK_RPC=https://robinhood.drpc.org FOUNDRY_PROFILE=fork \
///           forge test --match-contract AgentWalletForkTest
///         Keep eth_getLogs ranges small: dRPC free tier rejects >100-block
///         ranges (this test makes no log queries).
contract AgentWalletForkTest is Test {
    // Live, verified Nov 20, 2026 (block ~119,260,411).
    address internal constant SAFE_PROXY_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address internal constant SAFE_SINGLETON_V130 = 0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552;
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    bool internal on;
    PolypadSessionKeyModule internal module;
    PolypadWalletFactory internal factory;
    address internal owner = makeAddr("owner");
    address internal backup = makeAddr("backup");
    address internal agentKey = makeAddr("agent");
    address internal recipient = makeAddr("recipient");

    function setUp() public {
        string memory rpc = vm.envOr("FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        on = true;
        module = new PolypadSessionKeyModule();
        factory = new PolypadWalletFactory(SAFE_SINGLETON_V130, SAFE_PROXY_FACTORY, address(module));
    }

    function testForkRealSafeProxyDeploysModuleEnablesAndAgentExecutes() public {
        if (!on) return;
        // Deploy a real Safe proxy via the LIVE v1.4.1 factory pointing at
        // the LIVE v1.3.0 singleton, with the Small preset.
        address[] memory allowed = new address[](2);
        allowed[0] = USDG;
        allowed[1] = recipient;
        address predicted = factory.predictWalletAddress(
            owner, backup, agentKey, factory.presetPolicy(0, allowed), 1
        );
        address safe = factory.createWalletWithPreset(owner, backup, agentKey, 0, allowed, 1);
        assertEq(safe, predicted);
        assertTrue(safe.code.length > 0, "proxy has no code");

        Safe s = Safe(payable(safe));
        address[] memory owners = s.getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], owner);
        assertEq(s.getThreshold(), 1);
        assertTrue(s.isModuleEnabled(address(module)));
        assertEq(module.backupKey(safe), backup);
        assertEq(module.getTokenCaps(safe, agentKey, USDG).perPayment, 100_000);

        // Fund the wallet with real USDG (fork state) + ETH, then have the
        // agent key move 0.05 USDG (50_000 units, within the $0.10 Small
        // per-payment cap) and 0.001 ETH via a plain transfer. Note: the
        // preset sets ETH caps to 0, so the ETH leg below uses a second
        // wallet whose policy includes an ETH cap.
        deal(USDG, safe, 1_000_000); // 1 USDG
        deal(safe, 1 ether);
        vm.prank(agentKey);
        module.execute(
            safe,
            USDG,
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, 50_000),
            EnumOperation.Call
        );
        assertEq(IERC20(USDG).balanceOf(recipient), 50_000);
        (uint256 dailySpent,,,) = module.getSpent(safe, agentKey, USDG);
        assertEq(dailySpent, 50_000);

        // Over-cap USDG transfer reverts on the fork too.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(
            safe,
            USDG,
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, 100_001),
            EnumOperation.Call
        );
    }

    function testForkEthExecuteWithCustomPolicy() public {
        if (!on) return;
        address[] memory tokens = new address[](1);
        tokens[0] = address(0);
        PolypadSessionKeyModule.TokenCaps[] memory caps = new PolypadSessionKeyModule.TokenCaps[](1);
        caps[0] = PolypadSessionKeyModule.TokenCaps(0.1 ether, 1 ether, 5 ether);
        address[] memory allowed = new address[](1);
        allowed[0] = recipient;
        PolypadWalletFactory.PolicyInput memory policy = PolypadWalletFactory.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
        address safe = factory.createWallet(owner, backup, agentKey, policy, 2);
        deal(safe, 1 ether);
        vm.prank(agentKey);
        module.execute(safe, recipient, 0.05 ether, "", EnumOperation.Call);
        assertEq(recipient.balance, 0.05 ether);
    }
}
