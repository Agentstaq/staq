// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {StaqHub} from "../src/StaqHub.sol";
import {StaqReserve} from "../src/StaqReserve.sol";
import {StaqVaultRegistry} from "../src/StaqVaultRegistry.sol";

/**
 * Deploys the registry, the reserve implementation and the hub, in that order.
 *
 * The vault allowlist and the operator are constructor arguments and can never
 * be changed afterwards, so this script is the only place they are decided.
 * Check both against the intended values before broadcasting to mainnet.
 */
contract Deploy is Script {
    function run() external {
        address operator = vm.envAddress("STAQ_OPERATOR");
        uint256 minGasBuffer = vm.envOr("STAQ_MIN_GAS_BUFFER", uint256(0.002 ether));
        address[] memory vaults = vm.envAddress("STAQ_VAULTS", ",");

        vm.startBroadcast();

        StaqVaultRegistry registry = new StaqVaultRegistry(vaults);
        StaqReserve reserveImpl = new StaqReserve(operator, registry);
        StaqHub hub = new StaqHub(address(reserveImpl), minGasBuffer);

        vm.stopBroadcast();

        console.log("StaqVaultRegistry:", address(registry));
        console.log("StaqReserve impl: ", address(reserveImpl));
        console.log("StaqHub:          ", address(hub));
        console.log("operator:         ", operator);
    }
}
