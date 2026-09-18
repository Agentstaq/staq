// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {GasBufferTooLow, ZeroAmount, RefUsed} from "./Errors.sol";

contract StaqHub {
    using SafeERC20 for IERC20;

    address public immutable reserveImpl;
    uint256 public immutable minGasBuffer;
    mapping(address owner => mapping(bytes32 ref => bool)) public refUsed;

    event ReserveCreated(address indexed owner, address reserve);
    event Allocated(address indexed owner, address indexed token, uint256 amount, bytes32 indexed ref);

    constructor(address _reserveImpl, uint256 _minGasBuffer) {
        reserveImpl = _reserveImpl;
        minGasBuffer = _minGasBuffer;
    }

    function reserveOf(address owner) public view returns (address) {
        return Clones.predictDeterministicAddressWithImmutableArgs(reserveImpl, abi.encode(owner), _salt(owner));
    }

    function allocate(address token, uint256 amount, bytes32 ref) external {
        address reserve = _prepare(ref, amount);
        IERC20(token).safeTransferFrom(msg.sender, reserve, amount);
        emit Allocated(msg.sender, token, amount, ref);
    }

    function allocateNative(bytes32 ref) external payable {
        address reserve = _prepare(ref, msg.value);
        require(msg.sender.balance >= minGasBuffer, GasBufferTooLow());
        Address.sendValue(payable(reserve), msg.value);
        emit Allocated(msg.sender, address(0), msg.value, ref);
    }

    function _prepare(bytes32 ref, uint256 amount) private returns (address reserve) {
        require(amount > 0, ZeroAmount());
        require(!refUsed[msg.sender][ref], RefUsed());
        refUsed[msg.sender][ref] = true;
        reserve = reserveOf(msg.sender);
        if (reserve.code.length == 0) {
            Clones.cloneDeterministicWithImmutableArgs(reserveImpl, abi.encode(msg.sender), _salt(msg.sender));
            emit ReserveCreated(msg.sender, reserve);
        }
    }

    function _salt(address owner) private pure returns (bytes32) {
        return bytes32(uint256(uint160(owner)));
    }
}
