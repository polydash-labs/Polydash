// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.9.0;

import {Vm} from "forge-std/Vm.sol";

/// @notice Shared pin for Robinhood Chain (4663) fork tests.
///         Block 117_476_417 (2026-11-18 14:45 UTC): 0.5 WETH quotes 881.275537 USDG,
///         above the 800 USDG floor, and the USDG/WETH pool still has a 6-hour
///         observation window. The public RPC prunes this state. dRPC serves it.
///         CI's Alchemy endpoint (secret FORK_RPC_URL) already served older pins
///         (110_526_500) on 2026-12-05, so it serves this block too. If it does not,
///         use https://robinhood.drpc.org.
///         `FORK_BLOCK=0` forks at the chain head (live market smoke only).
library ForkBlock {
    uint256 internal constant DEFAULT = 117_476_417;

    function select(Vm vm, string memory rpc) internal {
        uint256 blockNumber = vm.envOr("FORK_BLOCK", DEFAULT);
        if (blockNumber == 0) {
            vm.createSelectFork(rpc);
        } else {
            vm.createSelectFork(rpc, blockNumber);
        }
    }
}
