import { validateAssetUploadRequest } from "../utils/fileValidation.js";
import {
  pinFileToIPFS as defaultPinFileToIPFS,
  pinJSONToIPFS as defaultPinJSONToIPFS,
} from "../utils/pinata.js";

/**
 * Create an Express handler for uploading asset files and ERC-721 metadata to IPFS.
 * Uploads files in parallel and only pins metadata after all file uploads succeed.
 * Failed uploads intentionally do not unpin CIDs, because IPFS is content-addressed
 * and unpinning could remove files still referenced by previously uploaded assets.
 */
export function createUploadAssetBundle({
  pinFileToIPFS = defaultPinFileToIPFS,
  pinJSONToIPFS = defaultPinJSONToIPFS,
} = {}) {
  return async function uploadAssetBundle(req, res, next) {
    async function pinOptionalFile(entry) {
      if (!entry) {
        return null;
      }
      return pinFileToIPFS(entry.buffer, entry.fileName, {
        contentType: entry.contentType,
      });
    }

    try {
      const { name, description, image, certificate, inspectionReport } =
        validateAssetUploadRequest(req);

      // Run file uploads in parallel and wait for all to settle before proceeding.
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
      return next(error);
    }
  };
}

export const uploadAssetBundle = createUploadAssetBundle();
