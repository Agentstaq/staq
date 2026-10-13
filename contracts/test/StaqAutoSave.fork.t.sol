// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {StaqAutoSave, IStaqHub} from "../src/v2/StaqAutoSave.sol";

/// Runs against Base itself: `BASE_RPC=<url> forge test --match-contract StaqAutoSaveFork`.
/// Skipped when BASE_RPC is not set.
contract StaqAutoSaveForkTest is Test {
    IStaqHub constant HUB = IStaqHub(0xBAd52264820F196258728ddBd2B6eE9076042b5A);
    IERC20 constant USDC = IERC20(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    address constant OPERATOR = 0xdDbCA1ff9Af92E154ad1D676Df8fdF10F319F6c1;
    address constant WALLET = 0xee478415cc7a4576E6E03150223044127Eb4D6B2;

    function test_SavesIntoTheRealReserveOnBase() public {
        string memory rpc = vm.envOr("BASE_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);

        StaqAutoSave autoSave = new StaqAutoSave(HUB, USDC, OPERATOR, 10e6, 50e6);
        address reserve = HUB.reserveOf(WALLET);
        deal(address(USDC), WALLET, 5e6);
        uint256 before = USDC.balanceOf(reserve);

        vm.prank(WALLET);
        USDC.approve(address(autoSave), 5e6);
        vm.prank(OPERATOR);
        autoSave.save(WALLET, 0.05e6, keccak256("fork"));

        assertEq(reserve, 0xE03b26B45C42730D11a947784271085F351b6326);
        assertEq(USDC.balanceOf(reserve) - before, 0.05e6);
        assertEq(USDC.balanceOf(WALLET), 5e6 - 0.05e6);
    }
}
