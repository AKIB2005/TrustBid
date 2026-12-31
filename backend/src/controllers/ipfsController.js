import { validateAssetUploadRequest } from "../utils/fileValidation.js";
import {
  pinFileToIPFS as defaultPinFileToIPFS,
  pinJSONToIPFS as defaultPinJSONToIPFS,
  unpinFromIPFS as defaultUnpinFromIPFS,
} from "../utils/pinata.js";

/**
 * Create an Express handler for uploading asset files and ERC-721 metadata to IPFS.
 * Tracks every pinned CID and rolls back partial pins if a later step fails.
 */
export function createUploadAssetBundle({
  pinFileToIPFS = defaultPinFileToIPFS,
  pinJSONToIPFS = defaultPinJSONToIPFS,
  unpinFromIPFS = defaultUnpinFromIPFS,
} = {}) {
  async function rollbackPins(cids) {
    if (!cids.length) {
      return;
    }
    // Best-effort cleanup so partial failures do not leave orphan files on Pinata.
    await Promise.allSettled(
      cids.map((cid) => Promise.resolve().then(() => unpinFromIPFS(cid)))
    );
  }

  return async function uploadAssetBundle(req, res, next) {
    const pinnedCids = [];

    async function pinOptionalFile(entry) {
      if (!entry) {
        return null;
      }
      const cid = await pinFileToIPFS(entry.buffer, entry.fileName, {
        contentType: entry.contentType,
      });
      pinnedCids.push(cid);
      return cid;
    }

    try {
      const { name, description, image, certificate, inspectionReport } =
        validateAssetUploadRequest(req);

      // Settle all parallel uploads so every resolved CID is captured for rollback if one rejects.
      const settled = await Promise.allSettled([
        pinOptionalFile(image),
        pinOptionalFile(certificate),
        pinOptionalFile(inspectionReport),
      ]);

      const firstRejected = settled.find((r) => r.status === "rejected");
      if (firstRejected) {
        throw firstRejected.reason;
      }

      const [imageCID, certificateCID, inspectionReportCID] = settled.map(
        (r) => r.value
      );

      const metadata = {
        name,
        description,
        image: `ipfs://${imageCID}`,
        certificate: certificateCID ? `ipfs://${certificateCID}` : null,
        inspectionReport: inspectionReportCID
          ? `ipfs://${inspectionReportCID}`
          : null,
      };

      const metadataCID = await pinJSONToIPFS(metadata);

      return res.status(201).json({
        status: "success",
        metadataCID,
        metadataURI: `ipfs://${metadataCID}`,
      });
    } catch (error) {
      await rollbackPins(pinnedCids);
      return next(error);
    }
  };
}

export const uploadAssetBundle = createUploadAssetBundle();
