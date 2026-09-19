// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {StaqVaultRegistry} from "../StaqVaultRegistry.sol";
import {StaqFeeConfig} from "./StaqFeeConfig.sol";
import {NotOwner, NotAuthorized, VaultNotAllowed, ZeroAmount} from "../Errors.sol";

/**
 * @title StaqReserveV2
 * @notice One user's savings, with a performance fee on vault gains.
 *
 * @dev Identical to V1 in every respect that decides who can take money out.
 * `owner()` is still the only address funds can reach by claiming, `claim()`
 * still takes no recipient, and the operator still cannot do anything but move
 * funds between this reserve and an allowlisted vault.
 *
 * What is new is a fee, and it is deliberately narrow:
 *
 *  - It is charged **only on the gain a vault produced**, never on principal,
 *    never on a plain saved balance, and never on a claim of idle funds. Money
 *    that never went into a vault is never touched by it.
 *  - It is charged **only when funds leave a vault**, so a user who never earns
 *    anything never pays anything.
 *  - The rate is immutable, set once at deployment and capped at 20% by
 *    `StaqFeeConfig`.
 *  - If a vault loses value, there is no fee. The arithmetic cannot produce a
 *    negative gain, and a loss is not a gain to be taxed.
 *
 * Principal is tracked per vault because "yield" has to be a real number rather
 * than a balance that happens to be larger than it was. Savings arrive by plain
 * transfer with no hook this contract can see, so the balance alone can never
 * tell a deposit from a gain. What *is* observable is what this contract itself
 * put into a vault, and that is exactly what principal means here.
 */
contract StaqReserveV2 {
    using SafeERC20 for IERC20;

    /// @notice The address permitted to move funds between this reserve and allowed vaults.
    address public immutable operator;

    /// @notice The fixed set of vaults the operator may use.
    StaqVaultRegistry public immutable vaultRegistry;

    /// @notice Where the performance fee goes and how large it is. Read live.
    StaqFeeConfig public immutable feeConfig;

    /**
     * @notice Assets this reserve has put into each vault and not yet taken out.
     * @dev The cost basis. Anything redeemed above it is a gain.
     */
    mapping(address vault => uint256 assets) public vaultPrincipal;

    event Claimed(address indexed token, uint256 amount);
    event Invested(address indexed vault, uint256 assets, uint256 shares);
    event Redeemed(address indexed vault, uint256 shares, uint256 assets);
    event FeePaid(address indexed vault, address indexed token, uint256 gain, uint256 fee);

    constructor(address _operator, StaqVaultRegistry _vaultRegistry, StaqFeeConfig _feeConfig) {
        operator = _operator;
        vaultRegistry = _vaultRegistry;
        feeConfig = _feeConfig;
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
     *      `owner()`. There is no calldata that redirects this, and no fee is
     *      charged here. A fee on a claim would be a fee on savings; the fee in
     *      this contract is charged on a vault gain and nowhere else.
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
     * @dev The fee, if any, is settled inside the redeem before the claim, so
     *      what reaches the owner is what is theirs.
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

        // Cost basis grows by what actually went in, not by what was asked for.
        vaultPrincipal[vault] += amount;

        emit Invested(vault, amount, shares);
    }

    /// @notice Pull funds back out of a vault, into this reserve.
    function redeemFromVault(address vault, uint256 shares) external onlyOwnerOrOperator {
        if (shares == 0) revert ZeroAmount();
        _redeem(vault, shares);
    }

    /**
     * @dev Redeem, then settle the fee on whatever the redeemed portion gained.
     *
     * The principal attributed to a partial redemption is proportional to the
     * shares being redeemed, so redeeming half the position releases half the
     * cost basis. Doing it any other way would let someone redeem in slices and
     * pay a fee on the same gain more than once, or on none of it.
     */
    function _redeem(address vault, uint256 shares) private {
        if (!vaultRegistry.isAllowed(vault)) revert VaultNotAllowed();

        uint256 sharesHeld = IERC20(vault).balanceOf(address(this));

        // Both `receiver` and `owner` are this reserve. Redeeming straight to a
        // third party would route around the owner-only exit above.
        uint256 assets = IERC4626(vault).redeem(shares, address(this), address(this));
        emit Redeemed(vault, shares, assets);

        uint256 principal = vaultPrincipal[vault];
        uint256 released = sharesHeld == 0 ? principal : (principal * shares) / sharesHeld;
        if (released > principal) released = principal; // defensive; cannot exceed
        vaultPrincipal[vault] = principal - released;

        // A loss is not a gain. No fee, and nothing here can underflow.
        if (assets <= released) return;

        uint256 fee = ((assets - released) * feeConfig.feeBps()) / 10_000;
        if (fee == 0) return;

        address token = IERC4626(vault).asset();
        // Read at payment time, so a rotation takes effect without redeploying.
        IERC20(token).safeTransfer(feeConfig.feeRecipient(), fee);
        emit FeePaid(vault, token, assets - released, fee);
    }
}
