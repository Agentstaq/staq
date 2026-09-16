// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

error NotOwner();

contract StaqReserve {
    using SafeERC20 for IERC20;

    event Claimed(address indexed token, uint256 amount);

    receive() external payable {}

    function owner() public view returns (address) {
        return abi.decode(Clones.fetchCloneArgs(address(this)), (address));
    }

    function claim(address token, uint256 amount) public {
        address to = owner();
        require(msg.sender == to, NotOwner());
        if (token == address(0)) Address.sendValue(payable(to), amount);
        else IERC20(token).safeTransfer(to, amount);
        emit Claimed(token, amount);
    }

    function claimAll(address[] calldata tokens) external {
        for (uint256 i; i < tokens.length; ++i) {
            address t = tokens[i];
            uint256 bal = t == address(0) ? address(this).balance : IERC20(t).balanceOf(address(this));
            if (bal > 0) claim(t, bal);
        }
    }
}
