// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/**
 * Shared errors.
 *
 * Declared once so the hub and the reserve cannot drift into two different
 * `ZeroAmount`s that callers have to tell apart by selector.
 */
error GasBufferTooLow();
error ZeroAmount();
error RefUsed();
error NotOwner();
error NotAuthorized();
error VaultNotAllowed();
