// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/**
 * @title StaqVaultRegistry
 * @notice The set of yield vaults a reserve's operator is permitted to use.
 *
 * @dev Ownerless and fixed at deployment, on purpose.
 *
 * The operator can move user savings into any vault this registry allows. If
 * the list could be changed after deployment, whoever could change it could add
 * a contract of their own and have every reserve's operator move user funds
 * into it. An owner here would be an owner over everyone's savings, wearing a
 * different hat.
 *
 * So the list is immutable. Adding a vault means deploying a new registry and a
 * new reserve implementation, which existing users opt into. Their old reserve
 * keeps working and remains claimable either way, because claiming never
 * consults this registry.
 */
contract StaqVaultRegistry {
    error EmptyVaultList();
    error ZeroVault();
    error DuplicateVault();

    mapping(address vault => bool) private _allowed;

    /// @notice The full allowlist, exposed so it can be verified after deployment.
    address[] public vaults;

    event VaultAllowed(address indexed vault);

    constructor(address[] memory initialVaults) {
        if (initialVaults.length == 0) revert EmptyVaultList();

        for (uint256 i; i < initialVaults.length; ++i) {
            address vault = initialVaults[i];
            if (vault == address(0)) revert ZeroVault();
            if (_allowed[vault]) revert DuplicateVault();

            _allowed[vault] = true;
            vaults.push(vault);
            emit VaultAllowed(vault);
        }
    }

    function isAllowed(address vault) external view returns (bool) {
        return _allowed[vault];
    }

    function vaultCount() external view returns (uint256) {
        return vaults.length;
    }
}
