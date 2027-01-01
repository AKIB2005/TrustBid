// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IAuctionHouseCreate {
    function createAuction(
        address nftAddress,
        uint256 tokenId,
        uint256 startingPrice,
        uint256 minDeposit,
        uint256 commitDuration,
        uint256 revealDuration,
        string calldata metadataCID
    ) external returns (uint256);
}

/**
 * @title MockSilentFailERC721
 * @notice Test mock whose transferFrom returns without updating ownership.
 */
contract MockSilentFailERC721 {
    mapping(uint256 => address) private _owners;
    mapping(uint256 => address) private _approvals;
    uint256 public transferAttempts;

    function mint(address to, uint256 tokenId) external {
        _owners[tokenId] = to;
    }

    function approve(address spender, uint256 tokenId) external {
        _approvals[tokenId] = spender;
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        return _owners[tokenId];
    }

    function getApproved(uint256 tokenId) external view returns (address) {
        return _approvals[tokenId];
    }

    function isApprovedForAll(address, address) external pure returns (bool) {
        return false;
    }

    function transferFrom(address from, address to, uint256 tokenId) external {
        require(_owners[tokenId] == from && to != address(0), "Invalid transfer");
        transferAttempts += 1;
        // Intentionally leaves _owners[tokenId] unchanged to simulate silent escrow failure.
    }
}

/**
 * @title MockRevertingERC721
 * @notice Test mock whose transferFrom always reverts after passing approval checks.
 */
contract MockRevertingERC721 {
    mapping(uint256 => address) private _owners;
    mapping(uint256 => address) private _approvals;

    function mint(address to, uint256 tokenId) external {
        _owners[tokenId] = to;
    }

    function approve(address spender, uint256 tokenId) external {
        _approvals[tokenId] = spender;
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        return _owners[tokenId];
    }

    function getApproved(uint256 tokenId) external view returns (address) {
        return _approvals[tokenId];
    }

    function isApprovedForAll(address, address) external pure returns (bool) {
        return false;
    }

    function transferFrom(address, address, uint256) external pure {
        revert("Mock transfer failed");
    }
}

/**
 * @title MockReentrantERC721
 * @notice Test mock that attempts to reenter AuctionHouse.createAuction during transferFrom.
 */
contract MockReentrantERC721 {
    mapping(uint256 => address) private _owners;
    mapping(uint256 => address) private _approvals;
    address public targetAuctionHouse;
    bool public attackAttempted;

    function mint(address to, uint256 tokenId) external {
        _owners[tokenId] = to;
    }

    function approve(address spender, uint256 tokenId) external {
        _approvals[tokenId] = spender;
    }

    function setTargetAuctionHouse(address auctionHouse) external {
        targetAuctionHouse = auctionHouse;
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        return _owners[tokenId];
    }

    function getApproved(uint256 tokenId) external view returns (address) {
        return _approvals[tokenId];
    }

    function isApprovedForAll(address, address) external pure returns (bool) {
        return false;
    }

    function transferFrom(address from, address to, uint256 tokenId) external {
        require(_owners[tokenId] == from, "Not owner");
        _owners[tokenId] = to;
        if (!attackAttempted) {
            attackAttempted = true;
            _owners[tokenId + 1] = address(this);
            _approvals[tokenId + 1] = targetAuctionHouse;
            IAuctionHouseCreate(targetAuctionHouse).createAuction(
                address(this),
                tokenId + 1,
                1 ether,
                0.1 ether,
                3600,
                3600,
                "ipfs://QmReentrantAttempt"
            );
        }
    }
}
