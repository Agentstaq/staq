// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/IERC6093.sol";
import {StaqHub} from "../src/StaqHub.sol";
import {StaqVaultRegistry} from "../src/StaqVaultRegistry.sol";
import {StaqFeeConfig} from "../src/v2/StaqFeeConfig.sol";
import {StaqReserveV2} from "../src/v2/StaqReserveV2.sol";
import {
    StaqAutoSave,
    IStaqHub,
    AlreadySaved,
    OverSaveLimit,
    OverDailyLimit,
    ReserveNotDeployed,
    BadConfig
} from "../src/v2/StaqAutoSave.sol";
import {NotAuthorized, NotOwner, ZeroAmount} from "../src/Errors.sol";

contract MockUsdc is ERC20 {
    constructor() ERC20("Mock USDC", "mUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract StaqAutoSaveTest is Test {
    MockUsdc usdc;
    StaqHub hub;
    StaqAutoSave autoSave;

    address operator = address(0xDdd);
    address user = address(0xA11CE);
    address stranger = address(0xBAD);

    uint256 constant PER_SAVE = 10e6; // $10
    uint256 constant PER_DAY = 50e6; // $50
    bytes32 constant REF = keccak256("trade-1");

    function setUp() public {
        usdc = new MockUsdc();
        address[] memory vaults = new address[](1);
        vaults[0] = address(0x7A017);
        StaqVaultRegistry registry = new StaqVaultRegistry(vaults);
        StaqFeeConfig feeConfig = new StaqFeeConfig(1_000, address(0xFEE));
        StaqReserveV2 impl = new StaqReserveV2(operator, registry, feeConfig);
        hub = new StaqHub(address(impl), 0);
        autoSave = new StaqAutoSave(IStaqHub(address(hub)), IERC20(address(usdc)), operator, PER_SAVE, PER_DAY);

        usdc.mint(user, 1_000e6);
        _deployReserve(user);
        vm.prank(user);
        usdc.approve(address(autoSave), 50e6); // the one-time approval
    }

    /// The user's one-time setup: a first allocate deploys their reserve.
    function _deployReserve(address who) internal {
        vm.startPrank(who);
        usdc.approve(address(hub), 1);
        hub.allocate(address(usdc), 1, keccak256(abi.encode("setup", who)));
        vm.stopPrank();
    }

    function _save(uint256 amount, bytes32 ref) internal {
        vm.prank(operator);
        autoSave.save(user, amount, ref);
    }

    function test_SaveLandsInTheUsersOwnReserve() public {
        address reserve = hub.reserveOf(user);
        uint256 before = usdc.balanceOf(reserve);

        _save(0.05e6, REF);

        assertEq(usdc.balanceOf(reserve) - before, 0.05e6);
        assertTrue(autoSave.saved(user, REF));
        assertEq(usdc.allowance(user, address(autoSave)), 50e6 - 0.05e6, "spends from the budget");
    }

    function test_OnlyTheUserCanWithdrawWhatWasSaved() public {
        _save(5e6, REF);
        StaqReserveV2 reserve = StaqReserveV2(payable(hub.reserveOf(user)));

        vm.prank(operator);
        vm.expectRevert(NotOwner.selector);
        reserve.claim(address(usdc), 5e6);

        uint256 before = usdc.balanceOf(user);
        vm.prank(user);
        reserve.claim(address(usdc), 5e6);
        assertEq(usdc.balanceOf(user) - before, 5e6);
    }

    function test_OnlyTheOperatorCanSave() public {
        vm.prank(stranger);
        vm.expectRevert(NotAuthorized.selector);
        autoSave.save(user, 1e6, REF);

        vm.prank(user);
        vm.expectRevert(NotAuthorized.selector);
        autoSave.save(user, 1e6, REF);
    }

    function test_ATradeIsSavedOnce() public {
        _save(1e6, REF);
        vm.prank(operator);
        vm.expectRevert(AlreadySaved.selector);
        autoSave.save(user, 1e6, REF);
    }

    function test_ZeroIsRefused() public {
        vm.prank(operator);
        vm.expectRevert(ZeroAmount.selector);
        autoSave.save(user, 0, REF);
    }

    function test_PerSaveLimit() public {
        vm.prank(operator);
        vm.expectRevert(OverSaveLimit.selector);
        autoSave.save(user, PER_SAVE + 1, REF);

        _save(PER_SAVE, REF); // exactly the limit is fine
    }

    function test_DailyLimitResetsTheNextDay() public {
        vm.prank(user);
        usdc.approve(address(autoSave), 1_000e6);

        for (uint256 i; i < 5; ++i) {
            _save(PER_SAVE, keccak256(abi.encode(i)));
        }
        assertEq(autoSave.remainingToday(user), 0);

        vm.prank(operator);
        vm.expectRevert(OverDailyLimit.selector);
        autoSave.save(user, 1, keccak256("one more"));

        vm.warp(block.timestamp + 1 days);
        assertEq(autoSave.remainingToday(user), PER_DAY);
        _save(1e6, keccak256("tomorrow"));
    }

    function test_RevokingStopsEverything() public {
        vm.prank(user);
        usdc.approve(address(autoSave), 0);

        vm.prank(operator);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(autoSave), 0, 1e6)
        );
        autoSave.save(user, 1e6, REF);
        assertFalse(autoSave.saved(user, REF), "a failed save leaves the trade unsaved");
    }

    function test_CannotSpendPastTheBudget() public {
        vm.prank(user);
        usdc.approve(address(autoSave), 3e6);
        _save(2e6, keccak256("a"));

        vm.prank(operator);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(autoSave), 1e6, 2e6)
        );
        autoSave.save(user, 2e6, keccak256("b"));
    }

    function test_NoSaveIntoAReserveThatDoesNotExistYet() public {
        address fresh = address(0xF00D);
        usdc.mint(fresh, 100e6);
        vm.prank(fresh);
        usdc.approve(address(autoSave), 50e6);

        vm.prank(operator);
        vm.expectRevert(ReserveNotDeployed.selector);
        autoSave.save(fresh, 1e6, REF);

        _deployReserve(fresh);
        vm.prank(operator);
        autoSave.save(fresh, 1e6, REF);
        assertEq(usdc.balanceOf(hub.reserveOf(fresh)), 1e6 + 1);
    }

    function test_ATypoInTheConfigIsRefusedAtDeploy() public {
        IStaqHub h = IStaqHub(address(hub));
        IERC20 u = IERC20(address(usdc));
        vm.expectRevert(BadConfig.selector);
        new StaqAutoSave(IStaqHub(address(0x1234)), u, operator, PER_SAVE, PER_DAY);
        vm.expectRevert(BadConfig.selector);
        new StaqAutoSave(h, IERC20(address(0x1234)), operator, PER_SAVE, PER_DAY);
        vm.expectRevert(BadConfig.selector);
        new StaqAutoSave(h, u, address(0), PER_SAVE, PER_DAY);
        vm.expectRevert(BadConfig.selector);
        new StaqAutoSave(h, u, operator, 0, PER_DAY);
        vm.expectRevert(BadConfig.selector);
        new StaqAutoSave(h, u, operator, PER_DAY + 1, PER_DAY);
    }

    /// Whatever the operator asks for, money only ever leaves `who` for `who`'s reserve.
    function testFuzz_MoneyOnlyGoesToTheOwnersReserve(uint256 amount, bytes32 ref) public {
        amount = bound(amount, 1, PER_SAVE);
        address reserve = hub.reserveOf(user);
        uint256 userBefore = usdc.balanceOf(user);
        uint256 reserveBefore = usdc.balanceOf(reserve);
        uint256 operatorBefore = usdc.balanceOf(operator);

        _save(amount, ref);

        assertEq(userBefore - usdc.balanceOf(user), amount);
        assertEq(usdc.balanceOf(reserve) - reserveBefore, amount);
        assertEq(usdc.balanceOf(operator), operatorBefore);
        assertEq(usdc.balanceOf(address(autoSave)), 0, "the contract never holds money");
    }
}
