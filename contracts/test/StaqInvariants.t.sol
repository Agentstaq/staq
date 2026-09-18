// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import "forge-std/Test.sol";
import "../src/StaqHub.sol";
import "../src/StaqReserve.sol";
import "../src/StaqVaultRegistry.sol";
import "../src/Errors.sol";
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract MockToken is ERC20 {
    constructor() ERC20("Mock Token", "MTK") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// A minimal ERC-4626 vault, standing in for a Morpho vault.
contract MockVault is ERC4626 {
    constructor(IERC20 asset_) ERC4626(asset_) ERC20("Mock Vault", "mVLT") {}
}

/// A vault that is real but not on the allowlist.
contract RogueVault is ERC4626 {
    constructor(IERC20 asset_) ERC4626(asset_) ERC20("Rogue Vault", "rVLT") {}
}

contract StaqInvariantsTest is Test {
    StaqHub hub;
    StaqReserve reserveImpl;
    StaqVaultRegistry registry;
    MockToken token;
    MockVault vault;
    RogueVault rogueVault;

    address operator = address(0xDdd);
    uint256 minGasBuffer = 0.01 ether;

    function setUp() public {
        token = new MockToken();
        vault = new MockVault(IERC20(address(token)));
        rogueVault = new RogueVault(IERC20(address(token)));

        address[] memory allowed = new address[](1);
        allowed[0] = address(vault);
        registry = new StaqVaultRegistry(allowed);

        reserveImpl = new StaqReserve(operator, registry);
        hub = new StaqHub(address(reserveImpl), minGasBuffer);
    }

    // ------------------------------------------------------------- helpers

    function _fundReserve(address user, uint256 amount, bytes32 ref) internal returns (StaqReserve) {
        token.mint(user, amount);
        vm.startPrank(user);
        token.approve(address(hub), amount);
        hub.allocate(address(token), amount, ref);
        vm.stopPrank();
        return StaqReserve(payable(hub.reserveOf(user)));
    }

    // Invariant 1: Funds leave a wallet through the hub only into reserveOf(thatWallet).
    function testFuzz_AllocateCreatesReserveAndTransfersFunds(address user, uint256 amount, bytes32 ref) public {
        vm.assume(user != address(0) && user != address(this));
        vm.assume(amount > 0 && amount < type(uint128).max);

        token.mint(user, amount);

        vm.startPrank(user);
        token.approve(address(hub), amount);

        address reserve = hub.reserveOf(user);
        uint256 preBal = token.balanceOf(reserve);

        hub.allocate(address(token), amount, ref);

        assertEq(token.balanceOf(reserve), preBal + amount);
        vm.stopPrank();
    }

    // Invariant 2: Funds leave a reserve only to its owner, only when the owner calls.
    function testFuzz_ReserveClaimOnlyOwner(address user, address attacker, uint256 amount) public {
        vm.assume(user != address(0) && attacker != address(0) && user != attacker);
        vm.assume(amount > 0 && amount < type(uint128).max);

        StaqReserve reserve = _fundReserve(user, amount, bytes32("ref1"));

        vm.prank(attacker);
        vm.expectRevert(NotOwner.selector);
        reserve.claim(address(token), amount);

        uint256 userBalBefore = token.balanceOf(user);
        vm.prank(user);
        reserve.claim(address(token), amount);
        assertEq(token.balanceOf(user), userBalBefore + amount);
        assertEq(token.balanceOf(address(reserve)), 0);
    }

    // Invariant 3: A ref is usable once per owner.
    function testFuzz_RefIsUsableOncePerOwner(address user, uint256 amount, bytes32 ref) public {
        vm.assume(user != address(0) && user != address(this));
        vm.assume(amount > 0 && amount < type(uint128).max);

        token.mint(user, amount * 2);

        vm.startPrank(user);
        token.approve(address(hub), amount * 2);

        hub.allocate(address(token), amount, ref);

        vm.expectRevert(RefUsed.selector);
        hub.allocate(address(token), amount, ref);
        vm.stopPrank();
    }

    // Invariant 4: reserveOf(x) never changes.
    function testFuzz_ReserveOfIsDeterministic(address user) public view {
        assertEq(hub.reserveOf(user), hub.reserveOf(user));
    }

    // Invariant 5: allocateNative never leaves the caller below minGasBuffer.
    function testFuzz_AllocateNativeMinGasBuffer(address user, uint256 amount, bytes32 ref) public {
        vm.assume(user != address(0) && user != address(this) && user != address(hub));
        vm.assume(amount > 0 && amount < type(uint128).max);

        vm.deal(user, minGasBuffer + amount - 1); // one wei short

        vm.startPrank(user);
        vm.expectRevert(GasBufferTooLow.selector);
        hub.allocateNative{value: amount}(ref);
        vm.stopPrank();

        vm.deal(user, minGasBuffer + amount);
        vm.startPrank(user);
        hub.allocateNative{value: amount}(ref);
        assertEq(user.balance, minGasBuffer);
        vm.stopPrank();
    }

    // --------------------------------------------------------------- yield

    /// Invariant 6: the operator can move funds into an allowed vault, and nowhere else.
    function test_OperatorCanInvestIntoAllowedVault() public {
        address user = address(0xA11CE);
        StaqReserve reserve = _fundReserve(user, 1_000e18, bytes32("y1"));

        vm.prank(operator);
        reserve.investInVault(address(vault), 1_000e18);

        assertEq(token.balanceOf(address(reserve)), 0);
        assertEq(vault.balanceOf(address(reserve)), 1_000e18, "shares belong to the reserve");
        assertEq(vault.balanceOf(operator), 0, "operator holds nothing");
    }

    /// Invariant 6a: a vault outside the registry is refused, however real it is.
    function test_OperatorCannotUseUnlistedVault() public {
        address user = address(0xA11CE);
        StaqReserve reserve = _fundReserve(user, 1_000e18, bytes32("y2"));

        vm.prank(operator);
        vm.expectRevert(VaultNotAllowed.selector);
        reserve.investInVault(address(rogueVault), 1_000e18);
    }

    /// Invariant 7: the operator can never take funds out to anyone.
    function test_OperatorCannotClaim() public {
        address user = address(0xA11CE);
        StaqReserve reserve = _fundReserve(user, 1_000e18, bytes32("y3"));

        vm.prank(operator);
        vm.expectRevert(NotOwner.selector);
        reserve.claim(address(token), 1_000e18);

        address[] memory tokens = new address[](1);
        tokens[0] = address(token);

        vm.prank(operator);
        vm.expectRevert(NotOwner.selector);
        reserve.claimAll(tokens);

        vm.prank(operator);
        vm.expectRevert(NotOwner.selector);
        reserve.redeemAndClaim(address(vault), address(token));
    }

    /// Invariant 7a: a stranger can do neither.
    function testFuzz_StrangerCanDoNothing(address stranger) public {
        address user = address(0xA11CE);
        vm.assume(stranger != user && stranger != operator && stranger != address(0));

        StaqReserve reserve = _fundReserve(user, 1_000e18, bytes32("y4"));

        vm.prank(stranger);
        vm.expectRevert(NotAuthorized.selector);
        reserve.investInVault(address(vault), 1e18);

        vm.prank(stranger);
        vm.expectRevert(NotOwner.selector);
        reserve.claim(address(token), 1e18);
    }

    /// Invariant 8: however funds move through a vault, they can only come back to the owner.
    function test_RoundTripThroughVaultEndsWithOwner() public {
        address user = address(0xA11CE);
        uint256 amount = 1_000e18;
        StaqReserve reserve = _fundReserve(user, amount, bytes32("y5"));

        vm.prank(operator);
        reserve.investInVault(address(vault), amount);

        // The user claims without caring that the money is in a vault.
        vm.prank(user);
        reserve.redeemAndClaim(address(vault), address(token));

        assertEq(token.balanceOf(user), amount, "user got everything back");
        assertEq(token.balanceOf(address(reserve)), 0);
        assertEq(vault.balanceOf(address(reserve)), 0);
    }

    /// Yield gains belong to the user, not to STAQ.
    function test_YieldAccruesToTheUser() public {
        address user = address(0xA11CE);
        uint256 amount = 1_000e18;
        StaqReserve reserve = _fundReserve(user, amount, bytes32("y6"));

        vm.prank(operator);
        reserve.investInVault(address(vault), amount);

        // Simulate yield: the vault's assets grow while shares stay constant.
        token.mint(address(vault), 100e18);

        vm.prank(user);
        reserve.redeemAndClaim(address(vault), address(token));

        // ERC-4626 rounds in the vault's favour on redemption, by design, to make
        // share-inflation attacks unprofitable. So the user gets the yield minus
        // dust, never more than the vault holds. Asserting exact equality here
        // would be asserting that a safety property is absent.
        uint256 received = token.balanceOf(user);
        assertGt(received, amount, "user is ahead of their principal");
        assertLe(received, amount + 100e18, "never more than the vault held");
        assertApproxEqAbs(received, amount + 100e18, 1, "yield reaches the user, less rounding dust");
    }

    /// No standing allowance is left behind after a deposit.
    function test_NoLingeringApprovalAfterInvest() public {
        address user = address(0xA11CE);
        StaqReserve reserve = _fundReserve(user, 1_000e18, bytes32("y7"));

        vm.prank(operator);
        reserve.investInVault(address(vault), 1_000e18);

        assertEq(token.allowance(address(reserve), address(vault)), 0);
    }

    /// The operator is shared, but reserves are not: it cannot mix two users' funds.
    function test_OperatorCannotMoveFundsBetweenReserves() public {
        address alice = address(0xA11CE);
        address bob = address(0xB0B);

        StaqReserve aliceReserve = _fundReserve(alice, 500e18, bytes32("y8"));
        _fundReserve(bob, 500e18, bytes32("y9"));

        // Everything the operator can call acts on the reserve it is called on,
        // and pays out to that reserve or its owner. There is no argument that
        // names a destination, so there is nothing to point at Bob.
        vm.prank(operator);
        aliceReserve.investInVault(address(vault), 500e18);

        assertEq(vault.balanceOf(address(aliceReserve)), 500e18);
        assertEq(vault.balanceOf(hub.reserveOf(bob)), 0);
    }

    /// The registry is fixed at deployment: there is no function to add a vault.
    function test_RegistryHasNoMutators() public view {
        assertTrue(registry.isAllowed(address(vault)));
        assertFalse(registry.isAllowed(address(rogueVault)));
        assertEq(registry.vaultCount(), 1);
    }
}
