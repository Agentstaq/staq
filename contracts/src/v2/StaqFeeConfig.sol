// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

error FeeTooHigh();
error NotFeeRecipient();
error ZeroRecipient();

/**
 * @title StaqFeeConfig
 * @notice Where STAQ's performance fee goes, and how large it is.
 *
 * @dev The split here is the whole design.
 *
 *  - `feeBps` is **immutable and capped at deployment**. It is the only number
 *    that decides how much of a user's yield STAQ takes, so it is not a lever.
 *    A settable rate would mean whoever held the key could raise it to 100%
 *    after people had already deposited, which is the deal changing under
 *    someone who cannot see it coming.
 *
 *  - `feeRecipient` can be rotated, because an address is operational: keys get
 *    lost, companies get bank accounts, wallets get replaced. Only the current
 *    recipient may name the next one. There is no admin role, and no owner.
 *
 * What a stolen recipient key costs: fees that have not been paid yet. It
 * cannot touch a reserve, cannot reach anyone's principal, and cannot raise the
 * rate. Whoever holds that key was already receiving those fees.
 *
 * This contract holds no funds and never has a balance. It answers one
 * question, and `StaqReserveV2` reads it at the moment a fee is paid rather
 * than caching it, so a rotation takes effect immediately.
 */
contract StaqFeeConfig {
    /// @notice The hard ceiling on the fee, checked at deployment. 20%.
    uint16 public constant MAX_FEE_BPS = 2_000;

    /// @notice Share of *yield* taken as a fee, in basis points. Never changes.
    uint16 public immutable feeBps;

    /// @notice Where fees are sent. Rotatable by the current recipient only.
    address public feeRecipient;

    event FeeRecipientChanged(address indexed from, address indexed to);

    constructor(uint16 _feeBps, address _feeRecipient) {
        if (_feeBps > MAX_FEE_BPS) revert FeeTooHigh();
        if (_feeRecipient == address(0)) revert ZeroRecipient();

        feeBps = _feeBps;
        feeRecipient = _feeRecipient;
    }

    /**
     * @notice Hand the fee stream to a new address.
     * @dev Only the current recipient. Rotating to the zero address is refused:
     *      it would burn every future fee, and a reserve paying to `address(0)`
     *      would revert on transfer and block the user's own withdrawal.
     */
    function setFeeRecipient(address next) external {
        if (msg.sender != feeRecipient) revert NotFeeRecipient();
        if (next == address(0)) revert ZeroRecipient();

        emit FeeRecipientChanged(feeRecipient, next);
        feeRecipient = next;
    }
}
