// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {StaqHub} from "../src/StaqHub.sol";
import {StaqVaultRegistry} from "../src/StaqVaultRegistry.sol";
import {StaqFeeConfig} from "../src/v2/StaqFeeConfig.sol";
import {StaqReserveV2} from "../src/v2/StaqReserveV2.sol";

/**
 * Deploys the v2 set: fee config, registry, reserve implementation, hub.
 *
 * This does not replace anything. The v1 contracts on Base are immutable and
 * ownerless, so they keep running and every existing reserve stays claimable by
 * its owner forever. v2 is a separate deployment that new users land on and
 * existing users may move to, by claiming from the old reserve and saving into
 * the new one. Nobody is moved without signing for it.
 *
 * Four arguments, none of which can be changed afterwards:
 *
 *   STAQ_OPERATOR       the address allowed to move reserve funds into a vault.
 *                       Cannot withdraw, so a wrong one costs yield, not funds.
 *   STAQ_VAULTS         the vault allowlist. The one input here that could
 *                       actually lose user funds: verify every address against
 *                       Morpho's own deployment before running this.
 *   STAQ_FEE_RECIPIENT  where the performance fee goes. Rotatable later by the
 *                       recipient itself, so a mistake here is recoverable as
 *                       long as the address is one you control.
 *   STAQ_FEE_BPS        the fee, in basis points, charged on vault gains only.
 *                       Immutable and capped at 20% by StaqFeeConfig. 1000 is
 *                       10%. This one is a promise, not a setting.
 */
contract DeployV2 is Script {
    function run() external {
        address operator = vm.envAddress("STAQ_OPERATOR");
        address feeRecipient = vm.envAddress("STAQ_FEE_RECIPIENT");
        uint16 feeBps = uint16(vm.envOr("STAQ_FEE_BPS", uint256(1_000))); // 10%
        uint256 minGasBuffer = vm.envOr("STAQ_MIN_GAS_BUFFER", uint256(0.002 ether));
        address[] memory vaults = vm.envAddress("STAQ_VAULTS", ",");

        vm.startBroadcast();

        StaqFeeConfig feeConfig = new StaqFeeConfig(feeBps, feeRecipient);
        StaqVaultRegistry registry = new StaqVaultRegistry(vaults);
        StaqReserveV2 reserveImpl = new StaqReserveV2(operator, registry, feeConfig);
        StaqHub hub = new StaqHub(address(reserveImpl), minGasBuffer);

        vm.stopBroadcast();

        console.log("StaqFeeConfig:      ", address(feeConfig));
        console.log("StaqVaultRegistry:  ", address(registry));
        console.log("StaqReserveV2 impl: ", address(reserveImpl));
        console.log("StaqHub (v2):       ", address(hub));
        console.log("operator:           ", operator);
        console.log("fee recipient:      ", feeRecipient);
        console.log("fee bps:            ", feeBps);
    }
}
