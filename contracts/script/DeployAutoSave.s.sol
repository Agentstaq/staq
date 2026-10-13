// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {StaqAutoSave, IStaqHub} from "../src/v2/StaqAutoSave.sol";

/**
 * Deploys StaqAutoSave against the live v2 hub on Base.
 *
 * Every argument is immutable once deployed, so the defaults are the pinned
 * production values and an override has to be deliberate:
 *
 *   STAQ_HUB             the v2 hub whose `reserveOf` decides where saves land.
 *   STAQ_OPERATOR        the only address allowed to call `save`.
 *   STAQ_MAX_PER_SAVE    in USDC base units. 10000000 is $10.
 *   STAQ_MAX_PER_DAY     in USDC base units, per wallet per UTC day. $50.
 */
contract DeployAutoSave is Script {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    function run() external {
        address hub = vm.envOr("STAQ_HUB", address(0xBAd52264820F196258728ddBd2B6eE9076042b5A));
        address operator = vm.envOr("STAQ_OPERATOR", address(0xdDbCA1ff9Af92E154ad1D676Df8fdF10F319F6c1));
        uint256 maxPerSave = vm.envOr("STAQ_MAX_PER_SAVE", uint256(10e6));
        uint256 maxPerDay = vm.envOr("STAQ_MAX_PER_DAY", uint256(50e6));

        vm.startBroadcast();
        StaqAutoSave autoSave = new StaqAutoSave(IStaqHub(hub), IERC20(USDC), operator, maxPerSave, maxPerDay);
        vm.stopBroadcast();

        console.log("StaqAutoSave: ", address(autoSave));
        console.log("hub:          ", hub);
        console.log("operator:     ", operator);
        console.log("max per save: ", maxPerSave);
        console.log("max per day:  ", maxPerDay);
    }
}
