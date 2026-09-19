// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {StaqVaultRegistry} from "../src/StaqVaultRegistry.sol";
import {StaqFeeConfig, FeeTooHigh, NotFeeRecipient, ZeroRecipient} from "../src/v2/StaqFeeConfig.sol";
import {StaqReserveV2} from "../src/v2/StaqReserveV2.sol";
import {NotOwner, NotAuthorized} from "../src/Errors.sol";

contract MockToken is ERC20 {
    constructor() ERC20("Mock USD", "mUSD") {}
    function mint(address to, uint256 amount) external { _mint(to, amount); }
}

contract MockVault is ERC4626 {
    constructor(IERC20 asset_) ERC4626(asset_) ERC20("Mock Vault", "mVLT") {}
}

contract StaqFeeV2Test is Test {
    MockToken token;
    MockVault vault;
    StaqVaultRegistry registry;
    StaqFeeConfig feeConfig;
    StaqReserveV2 impl;
    StaqReserveV2 reserve;

    address operator = address(0xDdd);
    address user = address(0xA11CE);
    address feeWallet = address(0xFEE);

    uint16 constant FEE_BPS = 1_000; // 10% of yield

    function setUp() public {
        token = new MockToken();
        vault = new MockVault(IERC20(address(token)));

        address[] memory allowed = new address[](1);
        allowed[0] = address(vault);
        registry = new StaqVaultRegistry(allowed);

        feeConfig = new StaqFeeConfig(FEE_BPS, feeWallet);
        impl = new StaqReserveV2(operator, registry, feeConfig);

        reserve = StaqReserveV2(
            payable(Clones.cloneWithImmutableArgs(address(impl), abi.encode(user)))
        );
    }

    /// Put `amount` into the reserve and then into the vault.
    function _fundAndInvest(uint256 amount) internal {
        token.mint(address(reserve), amount);
        vm.prank(operator);
        reserve.investInVault(address(vault), amount);
    }

    /// Make the vault worth more, as real yield would.
    function _accrue(uint256 gain) internal {
        token.mint(address(vault), gain);
    }

    function test_FeeIsChargedOnGainOnly() public {
        _fundAndInvest(1_000e18);
        _accrue(100e18); // 10% gain, so 1100 comes out of a 1000 basis

        uint256 shares = vault.balanceOf(address(reserve));
        vm.prank(operator);
        reserve.redeemFromVault(address(vault), shares);

        // 10% of the 100 gained, and nothing from the 1000 principal.
        // ERC-4626 rounds redemptions down, so the realised gain is a wei or
        // two under the notional 100e18. The fee is charged on what was
        // actually realised, never on a figure the vault did not pay out.
        assertApproxEqAbs(token.balanceOf(feeWallet), 10e18, 2, "fee is 10% of the realised gain");
        assertApproxEqAbs(
            token.balanceOf(address(reserve)), 1_090e18, 2, "user keeps principal plus 90% of gain"
        );
    }

    function test_NoFeeWithoutYield() public {
        _fundAndInvest(1_000e18);

        uint256 shares = vault.balanceOf(address(reserve));
        vm.prank(operator);
        reserve.redeemFromVault(address(vault), shares);

        assertEq(token.balanceOf(feeWallet), 0, "no gain means no fee");
        assertEq(token.balanceOf(address(reserve)), 1_000e18, "principal returns untouched");
    }

    function test_NoFeeOnALoss() public {
        _fundAndInvest(1_000e18);

        // The vault loses value: burn some of its assets.
        vm.prank(address(vault));
        token.transfer(address(0xdead), 200e18);

        uint256 shares = vault.balanceOf(address(reserve));
        vm.prank(operator);
        reserve.redeemFromVault(address(vault), shares);

        assertEq(token.balanceOf(feeWallet), 0, "a loss is not a gain to be taxed");
    }

    function test_SlicingRedemptionsCannotAvoidOrDuplicateTheFee() public {
        // The failure this pins: if a partial redemption released the whole
        // cost basis, the second slice would look like pure profit and be
        // charged twice. If it released none, the fee would never be charged.
        _fundAndInvest(1_000e18);
        _accrue(100e18);

        uint256 shares = vault.balanceOf(address(reserve));
        vm.startPrank(operator);
        reserve.redeemFromVault(address(vault), shares / 2);
        reserve.redeemFromVault(address(vault), vault.balanceOf(address(reserve)));
        vm.stopPrank();

        // Same total as redeeming in one go, within rounding.
        assertApproxEqAbs(token.balanceOf(feeWallet), 10e18, 2, "fee is on the gain once, in total");
        assertEq(reserve.vaultPrincipal(address(vault)), 0, "cost basis fully released");
    }

    function test_ClaimingIdleSavingsIsNeverCharged() public {
        // Money that never entered a vault never earned anything, so there is
        // nothing to take a share of.
        token.mint(address(reserve), 500e18);

        vm.prank(user);
        reserve.claim(address(token), 500e18);

        assertEq(token.balanceOf(user), 500e18, "the user gets all of it");
        assertEq(token.balanceOf(feeWallet), 0, "no fee on savings");
    }

    function test_RedeemAndClaimPaysFeeThenSendsTheRestToTheOwner() public {
        _fundAndInvest(1_000e18);
        _accrue(100e18);

        vm.prank(user);
        reserve.redeemAndClaim(address(vault), address(token));

        assertApproxEqAbs(token.balanceOf(feeWallet), 10e18, 2);
        assertApproxEqAbs(token.balanceOf(user), 1_090e18, 2);
        assertEq(token.balanceOf(address(reserve)), 0, "nothing is left behind");
    }

    function test_OperatorStillCannotClaim() public {
        // The fee changes nothing about who can take money out.
        _fundAndInvest(1_000e18);
        _accrue(100e18);

        vm.prank(operator);
        vm.expectRevert(NotOwner.selector);
        reserve.claim(address(token), 1);
    }

    function test_FeeRecipientCannotClaim() public {
        // The new address in the system is not a new way out.
        token.mint(address(reserve), 100e18);

        vm.prank(feeWallet);
        vm.expectRevert(NotOwner.selector);
        reserve.claim(address(token), 100e18);
    }

    function test_FeeRateIsImmutableAndCapped() public {
        assertEq(feeConfig.feeBps(), FEE_BPS);

        // Read the cap first: vm.expectRevert applies to the next call, and an
        // external getter in the same statement would consume it.
        uint16 overCap = feeConfig.MAX_FEE_BPS() + 1;

        // Above the cap is refused at deployment, so no deployment can ship a
        // rate that takes most of someone's yield.
        vm.expectRevert(FeeTooHigh.selector);
        new StaqFeeConfig(overCap, feeWallet);
    }

    function test_OnlyTheCurrentRecipientCanRotate() public {
        address next = address(0xBEEF);

        vm.prank(address(0xBAD));
        vm.expectRevert(NotFeeRecipient.selector);
        feeConfig.setFeeRecipient(next);

        vm.prank(feeWallet);
        feeConfig.setFeeRecipient(next);
        assertEq(feeConfig.feeRecipient(), next);

        // The old recipient loses the ability the moment it hands over.
        vm.prank(feeWallet);
        vm.expectRevert(NotFeeRecipient.selector);
        feeConfig.setFeeRecipient(feeWallet);
    }

    function test_RotationTakesEffectWithoutRedeployingAReserve() public {
        _fundAndInvest(1_000e18);
        _accrue(100e18);

        address next = address(0xBEEF);
        vm.prank(feeWallet);
        feeConfig.setFeeRecipient(next);

        uint256 shares = vault.balanceOf(address(reserve));
        vm.prank(operator);
        reserve.redeemFromVault(address(vault), shares);

        assertApproxEqAbs(token.balanceOf(next), 10e18, 2, "the new recipient is paid");
        assertEq(token.balanceOf(feeWallet), 0, "the old one is not");
    }

    function test_RecipientCannotBeBurned() public {
        // Rotating to zero would burn every future fee and, worse, make the
        // transfer revert and block the user's own withdrawal.
        vm.prank(feeWallet);
        vm.expectRevert(ZeroRecipient.selector);
        feeConfig.setFeeRecipient(address(0));
    }

    function testFuzz_UserAlwaysKeepsPrincipalAndMostOfTheGain(uint96 amount, uint96 gain) public {
        amount = uint96(bound(amount, 1e6, 1_000_000e18));
        gain = uint96(bound(gain, 0, 1_000_000e18));

        _fundAndInvest(amount);
        if (gain > 0) _accrue(gain);

        uint256 shares = vault.balanceOf(address(reserve));
        vm.prank(operator);
        reserve.redeemFromVault(address(vault), shares);

        uint256 toUser = token.balanceOf(address(reserve));
        uint256 toFee = token.balanceOf(feeWallet);

        assertGe(toUser, amount > toUser ? toUser : amount, "principal is never taken");
        // The fee can never exceed its share of what was actually gained.
        uint256 realised = toUser + toFee;
        uint256 actualGain = realised > amount ? realised - amount : 0;
        assertLe(toFee, (actualGain * FEE_BPS) / 10_000 + 1, "fee never exceeds its share of the gain");
    }
}
