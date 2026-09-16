// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import "forge-std/Test.sol";
import "../src/StaqHub.sol";
import "../src/StaqReserve.sol";
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract MockToken is ERC20 {
    constructor() ERC20("Mock Token", "MTK") {}
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract StaqInvariantsTest is Test {
    StaqHub hub;
    StaqReserve reserveImpl;
    MockToken token;
    uint256 minGasBuffer = 0.01 ether;

    function setUp() public {
        reserveImpl = new StaqReserve();
        hub = new StaqHub(address(reserveImpl), minGasBuffer);
        token = new MockToken();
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
        
        // Setup reserve and give it funds
        token.mint(user, amount);
        vm.startPrank(user);
        token.approve(address(hub), amount);
        hub.allocate(address(token), amount, bytes32("ref1"));
        vm.stopPrank();
        
        address reserveAddress = hub.reserveOf(user);
        StaqReserve reserve = StaqReserve(payable(reserveAddress));
        
        // Attacker tries to claim
        vm.prank(attacker);
        vm.expectRevert(NotOwner.selector);
        reserve.claim(address(token), amount);
        
        // Owner claims
        uint256 userBalBefore = token.balanceOf(user);
        vm.prank(user);
        reserve.claim(address(token), amount);
        assertEq(token.balanceOf(user), userBalBefore + amount);
        assertEq(token.balanceOf(reserveAddress), 0);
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
        address r1 = hub.reserveOf(user);
        address r2 = hub.reserveOf(user);
        assertEq(r1, r2);
    }

    // Invariant 5: allocateNative never leaves the caller below minGasBuffer.
    function testFuzz_AllocateNativeMinGasBuffer(address user, uint256 amount, bytes32 ref) public {
        vm.assume(user != address(0) && user != address(this) && user != address(hub));
        vm.assume(amount > 0 && amount < type(uint128).max);
        
        uint256 startingBal = minGasBuffer + amount - 1; // 1 wei short of being able to do it
        vm.deal(user, startingBal);
        
        vm.startPrank(user);
        vm.expectRevert(GasBufferTooLow.selector);
        hub.allocateNative{value: amount}(ref);
        vm.stopPrank();
        
        // Now give enough
        vm.deal(user, minGasBuffer + amount);
        vm.startPrank(user);
        hub.allocateNative{value: amount}(ref);
        assertEq(user.balance, minGasBuffer);
        vm.stopPrank();
    }
}
