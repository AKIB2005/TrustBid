const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("AuctionHouse Security & Lifecycle", function () {
  const STARTING_PRICE = ethers.parseEther("1");
  const MIN_DEPOSIT = ethers.parseEther("0.1");
  const COMMIT_DURATION = 3600;
  const REVEAL_DURATION = 1800;
  const METADATA_CID = "ipfs://QmAuctionAssetMetadataCID001";

  async function deployAuctionFixture() {
    const [deployer, seller, otherUser, thirdUser] = await ethers.getSigners();

    const AssetNFT = await ethers.getContractFactory("AssetNFT");
    const assetNFT = await AssetNFT.deploy();
    await assetNFT.waitForDeployment();

    const AuctionHouse = await ethers.getContractFactory("AuctionHouse");
    const auctionHouse = await AuctionHouse.deploy();
    await auctionHouse.waitForDeployment();

    return {
      assetNFT,
      auctionHouse,
      auctionHouseAddress: await auctionHouse.getAddress(),
      assetNFTAddress: await assetNFT.getAddress(),
      deployer,
      seller,
      otherUser,
      thirdUser,
    };
  }

  async function mintAndApprove(assetNFT, seller, auctionHouseAddress, uri = METADATA_CID) {
    const tokenId = await assetNFT.connect(seller).mintAsset.staticCall(seller.address, uri);
    await assetNFT.connect(seller).mintAsset(seller.address, uri);
    await assetNFT.connect(seller).approve(auctionHouseAddress, tokenId);
    return tokenId;
  }

  describe("Deployment", function () {
    it("Initializes nextAuctionId and getAuctionCount to 0", async function () {
      const { auctionHouse } = await deployAuctionFixture();
      expect(await auctionHouse.nextAuctionId()).to.equal(0);
      expect(await auctionHouse.getAuctionCount()).to.equal(0);
    });
  });

  describe("Auction Creation & NFT Escrow", function () {
    it("Creates an auction, escrows the NFT, records state & deadlines, and emits AuctionCreated", async function () {
      const { assetNFT, auctionHouse, auctionHouseAddress, assetNFTAddress, seller } =
        await deployAuctionFixture();

      const tokenId = await mintAndApprove(assetNFT, seller, auctionHouseAddress);

      const expectedAuctionId = await auctionHouse
        .connect(seller)
        .createAuction.staticCall(
          assetNFTAddress,
          tokenId,
          STARTING_PRICE,
          MIN_DEPOSIT,
          COMMIT_DURATION,
          REVEAL_DURATION,
          METADATA_CID
        );
      expect(expectedAuctionId).to.equal(0);

      const tx = await auctionHouse
        .connect(seller)
        .createAuction(
          assetNFTAddress,
          tokenId,
          STARTING_PRICE,
          MIN_DEPOSIT,
          COMMIT_DURATION,
          REVEAL_DURATION,
          METADATA_CID
        );
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);
      const expectedCommitDeadline = BigInt(block.timestamp) + BigInt(COMMIT_DURATION);
      const expectedRevealDeadline = expectedCommitDeadline + BigInt(REVEAL_DURATION);

      await expect(tx)
        .to.emit(auctionHouse, "AuctionCreated")
        .withArgs(
          0,
          seller.address,
          assetNFTAddress,
          tokenId,
          STARTING_PRICE,
          expectedCommitDeadline,
          expectedRevealDeadline,
          METADATA_CID
        )
        .and.to.emit(assetNFT, "Transfer")
        .withArgs(seller.address, auctionHouseAddress, tokenId);

      // Verify NFT escrow ownership and balances
      expect(await assetNFT.ownerOf(tokenId)).to.equal(auctionHouseAddress);
      expect(await assetNFT.balanceOf(seller.address)).to.equal(0);
      expect(await assetNFT.balanceOf(auctionHouseAddress)).to.equal(1);

      // Verify stored Auction struct fields
      const auction = await auctionHouse.auctions(0);
      expect(auction.auctionId).to.equal(0);
      expect(auction.seller).to.equal(seller.address);
      expect(auction.nftAddress).to.equal(assetNFTAddress);
      expect(auction.tokenId).to.equal(tokenId);
      expect(auction.metadataCID).to.equal(METADATA_CID);
      expect(auction.startingPrice).to.equal(STARTING_PRICE);
      expect(auction.minDeposit).to.equal(MIN_DEPOSIT);
      expect(auction.commitDeadline).to.equal(expectedCommitDeadline);
      expect(auction.revealDeadline).to.equal(expectedRevealDeadline);
      expect(auction.highestBidder).to.equal(ethers.ZeroAddress);
      expect(auction.highestBid).to.equal(0);
      expect(auction.status).to.equal(0); // AuctionStatus.ACTIVE

      // Verify counters and phase
      expect(await auctionHouse.nextAuctionId()).to.equal(1);
      expect(await auctionHouse.getAuctionCount()).to.equal(1);
      expect(await auctionHouse.getPhase(0)).to.equal(0); // Phase.COMMIT
    });

    it("Allows permissionless auction creation using setApprovalForAll", async function () {
      const { assetNFT, auctionHouse, auctionHouseAddress, assetNFTAddress, otherUser } =
        await deployAuctionFixture();

      await assetNFT.connect(otherUser).mintAsset(otherUser.address, METADATA_CID);
      await assetNFT.connect(otherUser).setApprovalForAll(auctionHouseAddress, true);

      await expect(
        auctionHouse
          .connect(otherUser)
          .createAuction(
            assetNFTAddress,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.emit(auctionHouse, "AuctionCreated");

      expect(await assetNFT.ownerOf(1)).to.equal(auctionHouseAddress);
      const auction = await auctionHouse.auctions(0);
      expect(auction.seller).to.equal(otherUser.address);
    });

    it("Supports creating multiple auctions with unique sequential IDs", async function () {
      const { assetNFT, auctionHouse, auctionHouseAddress, assetNFTAddress, seller, otherUser } =
        await deployAuctionFixture();

      const token1 = await mintAndApprove(assetNFT, seller, auctionHouseAddress, "ipfs://QmAsset1");
      const token2 = await mintAndApprove(assetNFT, otherUser, auctionHouseAddress, "ipfs://QmAsset2");
      const token3 = await mintAndApprove(assetNFT, seller, auctionHouseAddress, "ipfs://QmAsset3");

      await auctionHouse
        .connect(seller)
        .createAuction(
          assetNFTAddress,
          token1,
          STARTING_PRICE,
          MIN_DEPOSIT,
          COMMIT_DURATION,
          REVEAL_DURATION,
          "ipfs://QmAsset1"
        );
      await auctionHouse
        .connect(otherUser)
        .createAuction(
          assetNFTAddress,
          token2,
          ethers.parseEther("2"),
          ethers.parseEther("0.2"),
          7200,
          3600,
          "ipfs://QmAsset2"
        );
      await auctionHouse
        .connect(seller)
        .createAuction(
          assetNFTAddress,
          token3,
          ethers.parseEther("5"),
          ethers.parseEther("0.5"),
          1800,
          900,
          "ipfs://QmAsset3"
        );

      expect(await auctionHouse.getAuctionCount()).to.equal(3);
      expect(await auctionHouse.nextAuctionId()).to.equal(3);

      const a0 = await auctionHouse.auctions(0);
      const a1 = await auctionHouse.auctions(1);
      const a2 = await auctionHouse.auctions(2);

      expect(a0.auctionId).to.equal(0);
      expect(a0.seller).to.equal(seller.address);
      expect(a0.tokenId).to.equal(token1);

      expect(a1.auctionId).to.equal(1);
      expect(a1.seller).to.equal(otherUser.address);
      expect(a1.tokenId).to.equal(token2);

      expect(a2.auctionId).to.equal(2);
      expect(a2.seller).to.equal(seller.address);
      expect(a2.tokenId).to.equal(token3);

      expect(await assetNFT.balanceOf(auctionHouseAddress)).to.equal(3);
    });
  });

  describe("Duplicate Listing, Ownership, Approval & Input Validation", function () {
    it("Rejects listing an NFT that is already held in escrow for an active auction", async function () {
      const { assetNFT, auctionHouse, auctionHouseAddress, assetNFTAddress, seller, otherUser } =
        await deployAuctionFixture();

      const tokenId = await mintAndApprove(assetNFT, seller, auctionHouseAddress);

      await auctionHouse
        .connect(seller)
        .createAuction(
          assetNFTAddress,
          tokenId,
          STARTING_PRICE,
          MIN_DEPOSIT,
          COMMIT_DURATION,
          REVEAL_DURATION,
          METADATA_CID
        );

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            tokenId,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "NFTAlreadyInEscrow");

      await expect(
        auctionHouse
          .connect(otherUser)
          .createAuction(
            assetNFTAddress,
            tokenId,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "NFTAlreadyInEscrow");

      expect(await auctionHouse.getAuctionCount()).to.equal(1);
    });

    it("Rejects zero NFT address, EOA address, and non-ERC721 contracts", async function () {
      const { auctionHouse, auctionHouseAddress, seller, otherUser } = await deployAuctionFixture();

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            ethers.ZeroAddress,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "InvalidNFTAddress");

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            otherUser.address,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "InvalidNFTAddress");

      // AuctionHouse itself does not implement IERC721.ownerOf
      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            auctionHouseAddress,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.reverted;

      expect(await auctionHouse.getAuctionCount()).to.equal(0);
    });

    it("Rejects zero startingPrice, zero minDeposit, and zero durations", async function () {
      const { assetNFT, auctionHouse, auctionHouseAddress, assetNFTAddress, seller } =
        await deployAuctionFixture();
      const tokenId = await mintAndApprove(assetNFT, seller, auctionHouseAddress);

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            tokenId,
            0,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "InvalidStartingPrice");

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            tokenId,
            STARTING_PRICE,
            0,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "InvalidMinDeposit");

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            tokenId,
            STARTING_PRICE,
            MIN_DEPOSIT,
            0,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "InvalidDuration");

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            tokenId,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            0,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "InvalidDuration");

      expect(await auctionHouse.getAuctionCount()).to.equal(0);
      expect(await assetNFT.ownerOf(tokenId)).to.equal(seller.address);
    });

    it("Rejects empty and whitespace-only metadataCID", async function () {
      const { assetNFT, auctionHouse, auctionHouseAddress, assetNFTAddress, seller } =
        await deployAuctionFixture();
      const tokenId = await mintAndApprove(assetNFT, seller, auctionHouseAddress);

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            tokenId,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            ""
          )
      ).to.be.revertedWithCustomError(auctionHouse, "EmptyMetadataCID");

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            tokenId,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            " \t\n\r "
          )
      ).to.be.revertedWithCustomError(auctionHouse, "EmptyMetadataCID");

      expect(await auctionHouse.getAuctionCount()).to.equal(0);
      expect(await assetNFT.ownerOf(tokenId)).to.equal(seller.address);
    });

    it("Rejects callers who do not own the NFT and non-existent token IDs", async function () {
      const { assetNFT, auctionHouse, auctionHouseAddress, assetNFTAddress, seller, otherUser } =
        await deployAuctionFixture();
      const tokenId = await mintAndApprove(assetNFT, seller, auctionHouseAddress);

      await expect(
        auctionHouse
          .connect(otherUser)
          .createAuction(
            assetNFTAddress,
            tokenId,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "NotNFTOwner");

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            999,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      )
        .to.be.revertedWithCustomError(assetNFT, "ERC721NonexistentToken")
        .withArgs(999);

      expect(await assetNFT.ownerOf(tokenId)).to.equal(seller.address);
      expect(await auctionHouse.getAuctionCount()).to.equal(0);
    });

    it("Rejects unapproved NFT transfers or tokens approved for a different spender", async function () {
      const { assetNFT, auctionHouse, assetNFTAddress, seller, otherUser } =
        await deployAuctionFixture();

      await assetNFT.connect(seller).mintAsset(seller.address, METADATA_CID);

      // No approval granted
      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "NFTNotApproved");

      // Approved to another address instead of AuctionHouse
      await assetNFT.connect(seller).approve(otherUser.address, 1);
      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            assetNFTAddress,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "NFTNotApproved");

      expect(await assetNFT.ownerOf(1)).to.equal(seller.address);
      expect(await auctionHouse.getAuctionCount()).to.equal(0);
    });
  });

  describe("Escrow Integrity & Reentrancy Protection", function () {
    it("Reverts and leaves no incomplete auction record if NFT transfer silently fails", async function () {
      const { auctionHouse, auctionHouseAddress, seller } = await deployAuctionFixture();

      const SilentFail = await ethers.getContractFactory("MockSilentFailERC721");
      const mockNFT = await SilentFail.deploy();
      await mockNFT.waitForDeployment();
      const mockNFTAddress = await mockNFT.getAddress();

      await mockNFT.mint(seller.address, 1);
      await mockNFT.approve(auctionHouseAddress, 1);

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            mockNFTAddress,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "NFTEscrowFailed");

      expect(await auctionHouse.getAuctionCount()).to.equal(0);
      expect(await auctionHouse.nextAuctionId()).to.equal(0);
      const emptyAuction = await auctionHouse.auctions(0);
      expect(emptyAuction.seller).to.equal(ethers.ZeroAddress);
      await expect(auctionHouse.getPhase(0)).to.be.revertedWith("Auction does not exist");
    });

    it("Reverts and leaves no incomplete auction record if NFT transferFrom reverts", async function () {
      const { auctionHouse, auctionHouseAddress, seller } = await deployAuctionFixture();

      const RevertingNFT = await ethers.getContractFactory("MockRevertingERC721");
      const mockNFT = await RevertingNFT.deploy();
      await mockNFT.waitForDeployment();
      const mockNFTAddress = await mockNFT.getAddress();

      await mockNFT.mint(seller.address, 1);
      await mockNFT.approve(auctionHouseAddress, 1);

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            mockNFTAddress,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWith("Mock transfer failed");

      expect(await auctionHouse.getAuctionCount()).to.equal(0);
      const emptyAuction = await auctionHouse.auctions(0);
      expect(emptyAuction.seller).to.equal(ethers.ZeroAddress);
    });

    it("Blocks reentrancy attacks during NFT transferFrom via ReentrancyGuard", async function () {
      const { auctionHouse, auctionHouseAddress, seller } = await deployAuctionFixture();

      const ReentrantNFT = await ethers.getContractFactory("MockReentrantERC721");
      const mockNFT = await ReentrantNFT.deploy();
      await mockNFT.waitForDeployment();
      const mockNFTAddress = await mockNFT.getAddress();

      await mockNFT.setTargetAuctionHouse(auctionHouseAddress);
      await mockNFT.mint(seller.address, 1);
      await mockNFT.approve(auctionHouseAddress, 1);

      await expect(
        auctionHouse
          .connect(seller)
          .createAuction(
            mockNFTAddress,
            1,
            STARTING_PRICE,
            MIN_DEPOSIT,
            COMMIT_DURATION,
            REVEAL_DURATION,
            METADATA_CID
          )
      ).to.be.revertedWithCustomError(auctionHouse, "ReentrancyGuardReentrantCall");

      expect(await auctionHouse.getAuctionCount()).to.equal(0);
      expect(await mockNFT.ownerOf(1)).to.equal(seller.address);
    });
  });

  // Pending (out of scope for Issue #12 / #132):
  // - 3-bidder lifecycle (Bob, Charlie, David)
  // - Front-running privacy check during COMMIT phase
  // - Tampered reveal rejection
  // - Non-revealer deposit slashing
  // - Zero-bid fallback returning AssetNFT to seller
  // - Reentrancy & double-withdraw protection on settleAuction / withdrawRefund
});
