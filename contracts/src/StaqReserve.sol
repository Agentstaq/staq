// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {StaqVaultRegistry} from "./StaqVaultRegistry.sol";
import {NotOwner, NotAuthorized, VaultNotAllowed, ZeroAmount} from "./Errors.sol";

/**
 * @title StaqReserve
 * @notice One user's savings. Deployed as a clone by StaqHub, owner baked in.
 *
 * @dev Two roles, deliberately unequal:
 *
 *  - `owner()` is the user's own wallet, read from the clone's immutable args.
 *    It is the only address funds can ever leave to, and the only one that can
 *    make them leave.
 *
 *  - `operator` is a single shared address (STAQ's yield agent) that can move
 *    funds between this reserve and an allowlisted vault, in either direction,
 *    and nothing else. It cannot claim, cannot choose a recipient, and cannot
 *    reach a vault outside the registry.
 *
 * The worst a fully compromised operator can do to any user is park their
 * savings in an allowlisted yield vault, or bring them back. It can never pay
 * itself, because no function here accepts a recipient argument at all.
 */
contract StaqReserve {
    using SafeERC20 for IERC20;

    /// @notice The address permitted to move funds between this reserve and allowed vaults.
    address public immutable operator;

    /// @notice The fixed set of vaults the operator may use.
    StaqVaultRegistry public immutable vaultRegistry;

    event Claimed(address indexed token, uint256 amount);
    event Invested(address indexed vault, uint256 assets, uint256 shares);
    event Redeemed(address indexed vault, uint256 shares, uint256 assets);

    constructor(address _operator, StaqVaultRegistry _vaultRegistry) {
        operator = _operator;
        vaultRegistry = _vaultRegistry;
    }

    receive() external payable {}

    /**
     * @notice The user this reserve belongs to.
     * @dev Read from the clone's immutable args, so there is no initializer to
     *      front-run and no storage slot that could ever be rewritten.
     */
    function owner() public view returns (address) {
        return abi.decode(Clones.fetchCloneArgs(address(this)), (address));
    }

    modifier onlyOwner() {
        if (msg.sender != owner()) revert NotOwner();
        _;
    }

    /// @dev Yield moves are the only thing the operator shares with the owner.
    modifier onlyOwnerOrOperator() {
        if (msg.sender != owner() && msg.sender != operator) revert NotAuthorized();
        _;
    }

    // ------------------------------------------------------------------ exit

    /**
     * @notice Send funds to the owner. `address(0)` is native ETH.
     * @dev No recipient parameter exists, by design: the destination is always
     *      `owner()`. There is no calldata that redirects this.
     */
    function claim(address token, uint256 amount) public onlyOwner {
        address to = owner();
        if (token == address(0)) Address.sendValue(payable(to), amount);
        else IERC20(token).safeTransfer(to, amount);
        emit Claimed(token, amount);
    }

    function claimAll(address[] calldata tokens) external onlyOwner {
        for (uint256 i; i < tokens.length; ++i) {
            address t = tokens[i];
            uint256 bal = t == address(0) ? address(this).balance : IERC20(t).balanceOf(address(this));
            if (bal > 0) claim(t, bal);
        }
    }

    /**
     * @notice Exit a vault and take everything home in one transaction.
     * @dev The path users actually want when their savings are earning: they
     *      should not have to know the money is in a vault, or redeem and claim
     *      as two separate steps.
     */
    function redeemAndClaim(address vault, address token) external onlyOwner {
        uint256 shares = IERC20(vault).balanceOf(address(this));
        if (shares > 0) _redeem(vault, shares);

        uint256 balance = IERC20(token).balanceOf(address(this));
        if (balance > 0) claim(token, balance);
    }

    // ----------------------------------------------------------------- yield

    /**
     * @notice Move idle funds into an allowed vault. Shares are held by this reserve.
     * @dev Approves the exact amount rather than an unlimited allowance: this
     *      runs often, and a standing infinite approval to a vault is a standing
     *      invitation for any future bug in it to take the whole balance.
     */
    function investInVault(address vault, uint256 amount) external onlyOwnerOrOperator {
        if (amount == 0) revert ZeroAmount();
        if (!vaultRegistry.isAllowed(vault)) revert VaultNotAllowed();

        IERC20 asset = IERC20(IERC4626(vault).asset());
        asset.forceApprove(vault, amount);

        // `receiver` is this reserve. Shares minted anywhere else would be a gift
        // paid for with the user's savings.
        uint256 shares = IERC4626(vault).deposit(amount, address(this));

        // Leave no standing allowance behind if the vault pulled less than asked.
        asset.forceApprove(vault, 0);

        emit Invested(vault, amount, shares);
    }

    /// @notice Pull funds back out of a vault, into this reserve.
    function redeemFromVault(address vault, uint256 shares) external onlyOwnerOrOperator {
        if (shares == 0) revert ZeroAmount();
        _redeem(vault, shares);
    }

    function _redeem(address vault, uint256 shares) private {
        if (!vaultRegistry.isAllowed(vault)) revert VaultNotAllowed();

        // Both `receiver` and `owner` are this reserve. Redeeming straight to a
        // third party would route around the owner-only exit above.
        uint256 assets = IERC4626(vault).redeem(shares, address(this), address(this));
        emit Redeemed(vault, shares, assets);
    }
}
