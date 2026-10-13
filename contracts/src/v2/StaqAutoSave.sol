// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ZeroAmount, NotAuthorized} from "../Errors.sol";

interface IStaqHub {
    function reserveOf(address owner) external view returns (address);
}

error AlreadySaved();
error OverSaveLimit();
error OverDailyLimit();
error ReserveNotDeployed();
error BadConfig();

/**
 * Saves for a wallet that approved it once, so nobody has to confirm each save.
 *
 * Bankr's wallet sends money only to a recipient and an amount the user typed,
 * so a save cannot be sent by the agent after a trade unless the user types the
 * amount and the address every time. Here the user instead approves this
 * contract for a USDC budget once, and the STAQ operator moves each save.
 *
 * The operator can only ever move a user's USDC into that same user's own
 * reserve, derived from the pinned hub, which only the user can withdraw from.
 * So the worst a leaked operator key can do is save too much of someone's money
 * for them, bounded by:
 *
 *   - the allowance, which is the user's own budget and revocable at any time
 *     with approve(this, 0);
 *   - `maxPerSave` and `maxPerDay`, fixed at deploy;
 *   - one save per `ref`, so the same trade is never saved twice, however many
 *     times a server retries.
 *
 * Days are UTC days, so up to twice `maxPerDay` can move in the hours either
 * side of midnight. The allowance still bounds the total.
 *
 * No owner, no upgrade, no way to change any of this after deploy.
 */
contract StaqAutoSave {
    using SafeERC20 for IERC20;

    IStaqHub public immutable hub;
    IERC20 public immutable usdc;
    address public immutable operator;
    uint256 public immutable maxPerSave;
    uint256 public immutable maxPerDay;

    mapping(address user => mapping(bytes32 ref => bool)) public saved;
    mapping(address user => mapping(uint256 day => uint256)) public savedOnDay;

    event Saved(address indexed user, address indexed reserve, uint256 amount, bytes32 indexed ref);

    constructor(IStaqHub _hub, IERC20 _usdc, address _operator, uint256 _maxPerSave, uint256 _maxPerDay) {
        // Nothing here can be changed later, so a typo is refused rather than deployed.
        require(address(_hub).code.length > 0 && address(_usdc).code.length > 0, BadConfig());
        require(_operator != address(0), BadConfig());
        require(_maxPerSave > 0 && _maxPerSave <= _maxPerDay, BadConfig());
        hub = _hub;
        usdc = _usdc;
        operator = _operator;
        maxPerSave = _maxPerSave;
        maxPerDay = _maxPerDay;
    }

    /// Move `amount` of `user`'s USDC into `user`'s own reserve, for the trade `ref`.
    function save(address user, uint256 amount, bytes32 ref) external {
        require(msg.sender == operator, NotAuthorized());
        require(amount > 0, ZeroAmount());
        require(amount <= maxPerSave, OverSaveLimit());
        require(!saved[user][ref], AlreadySaved());

        uint256 day = block.timestamp / 1 days;
        uint256 today = savedOnDay[user][day] + amount;
        require(today <= maxPerDay, OverDailyLimit());

        // A transfer to a reserve with no code would succeed and strand the
        // money behind a contract that does not exist yet.
        address reserve = hub.reserveOf(user);
        require(reserve.code.length > 0, ReserveNotDeployed());

        saved[user][ref] = true;
        savedOnDay[user][day] = today;
        // `user` is chosen by the operator, which is the point: it is safe
        // because the destination is not. Money only moves from `user` to
        // `user`'s own reserve.
        // slither-disable-next-line arbitrary-send-erc20
        usdc.safeTransferFrom(user, reserve, amount);
        emit Saved(user, reserve, amount, ref);
    }

    /// How much more `user` can save today, before the allowance is considered.
    function remainingToday(address user) external view returns (uint256) {
        uint256 used = savedOnDay[user][block.timestamp / 1 days];
        return used >= maxPerDay ? 0 : maxPerDay - used;
    }
}
