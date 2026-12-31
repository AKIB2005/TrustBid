import { CID } from "multiformats/cid";
import { base32, base32upper } from "multiformats/bases/base32";
import { base58btc } from "multiformats/bases/base58";

const CID_DECODER = base32.decoder.or(base32upper.decoder).or(base58btc.decoder);
const PINATA_PIN_FILE_URL = "https://api.pinata.cloud/pinning/pinFileToIPFS";
const PINATA_PIN_JSON_URL = "https://api.pinata.cloud/pinning/pinJSONToIPFS";
const PINATA_UNPIN_BASE_URL = "https://api.pinata.cloud/pinning/unpin";
const DEFAULT_TIMEOUT_MS = 30000;

const PLACEHOLDER_JWTS = new Set([
  "your_pinata_jwt_token_here",
  "your_pinata_jwt_here",
  "your-pinata-jwt",
  "replace_with_pinata_jwt",
]);

/**
 * Error raised when communicating with Pinata fails.
 */
export class PinataError extends Error {
  constructor(message, statusCode = 502, code = "PINATA_ERROR") {
    super(message);
    this.name = "PinataError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function isValidCid(cid) {
  if (typeof cid !== "string") {
    return false;
  }
  const trimmed = cid.trim();
  if (!trimmed) {
    return false;
  }
  try {
    CID.parse(trimmed, CID_DECODER);
    return true;
  } catch {
    return false;
  }
}

function getTimeoutMs(overrideMs) {
  const candidate = overrideMs ?? Number(process.env.PINATA_TIMEOUT_MS);
  if (Number.isFinite(candidate) && candidate > 0) {
    return candidate;
  }
  return DEFAULT_TIMEOUT_MS;
}

function resolveJwt(overrideJwt) {
  const raw = (overrideJwt ?? process.env.PINATA_JWT ?? "").trim();
  const token = raw.replace(/^Bearer\s+/i, "").trim();
  if (
    !token ||
    PLACEHOLDER_JWTS.has(token.toLowerCase()) ||
    /^<.*>$/.test(token)
  ) {
    throw new PinataError(
      "Pinata service is not configured",
      503,
      "PINATA_NOT_CONFIGURED"
    );
  }
  return token;
}

function scrubSecrets(text, jwt) {
  let clean = String(text || "");
  if (jwt) {
    clean = clean.replaceAll(jwt, "[REDACTED]");
  }
  return clean.replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, "Bearer [REDACTED]");
}

function extractIpfsHash(data) {
  const cid = typeof data?.IpfsHash === "string" ? data.IpfsHash.trim() : "";
  if (cid && isValidCid(cid)) {
    return cid;
  }
  throw new PinataError(
    "Pinata returned an invalid response without a valid CID",
    502,
    "PINATA_INVALID_RESPONSE"
  );
}

function extractUpstreamReason(data) {
  if (!data || typeof data !== "object") {
    return "";
  }
  if (typeof data.error === "string") {
    return data.error.trim();
  }
  if (data.error && typeof data.error === "object") {
    const details = data.error.details || data.error.reason || "";
    return typeof details === "string" ? details.trim() : "";
  }
  if (typeof data.message === "string") {
    return data.message.trim();
  }
  return "";
}

async function parseErrorBody(response, signal) {
  let text = "";
  try {
    text = await response.text();
  } catch (error) {
    if (
      signal?.aborted ||
      error?.name === "AbortError" ||
      error?.name === "TimeoutError"
    ) {
      throw new PinataError("Pinata request timed out", 504, "PINATA_TIMEOUT");
    }
    return null;
  }
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

function classifyUpstreamStatus(status, data, jwt) {
  if (status === 401 || status === 403) {
    return new PinataError(
      "Pinata authentication failed",
      502,
      "PINATA_AUTH_FAILED"
    );
  }
  if (status === 429) {
    return new PinataError(
      "Pinata rate limit exceeded, please retry later",
      503,
      "PINATA_RATE_LIMITED"
    );
  }
  const reason = scrubSecrets(extractUpstreamReason(data), jwt);
  const detail = reason ? `: ${reason}` : ` (HTTP ${status})`;
  return new PinataError(
    `Pinata upload failed${detail}`,
    502,
    "PINATA_UPSTREAM_ERROR"
  );
}

/**
 * Execute a Pinata HTTP request and read its response body under a single
 * end-to-end timeout so slow headers or stalled response bodies both time out.
 */
async function executeWithTimeout(fetchFn, url, init, timeoutMs, handleResponse) {
  const controller = new AbortController();
  const { signal } = controller;

  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new PinataError("Pinata request timed out", 504, "PINATA_TIMEOUT"));
    }, timeoutMs);
  });

  const workPromise = (async () => {
    let response;
    try {
      response = await fetchFn(url, {
        ...init,
        signal,
      });
    } catch (error) {
      if (error instanceof PinataError) {
        throw error;
      }
      if (
        signal.aborted ||
        error?.name === "AbortError" ||
        error?.name === "TimeoutError"
      ) {
        throw new PinataError("Pinata request timed out", 504, "PINATA_TIMEOUT");
      }
      throw new PinataError(
        "Unable to reach Pinata IPFS service",
        502,
        "PINATA_NETWORK_ERROR"
      );
    }

    return handleResponse(response, signal);
  })();

  // Prevent unhandled rejections if the timeout wins the race while work rejects later.
  workPromise.catch(() => {});

  try {
    return await Promise.race([workPromise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

async function readPinResponseCid(response, signal, jwt) {
  if (!response.ok) {
    const errBody = await parseErrorBody(response, signal);
    throw classifyUpstreamStatus(response.status, errBody, jwt);
  }

  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (
      signal.aborted ||
      error?.name === "AbortError" ||
      error?.name === "TimeoutError"
    ) {
      throw new PinataError("Pinata request timed out", 504, "PINATA_TIMEOUT");
    }
    throw new PinataError(
      "Pinata returned malformed JSON response",
      502,
      "PINATA_INVALID_RESPONSE"
    );
  }

  return extractIpfsHash(data);
}

/**
 * Pin a file buffer to IPFS via Pinata using Node native fetch and FormData.
 * @param {Buffer} buffer
 * @param {string} fileName
 * @param {{ fetchFn?: typeof fetch, jwt?: string, timeoutMs?: number, contentType?: string }} [options]
 * @returns {Promise<string>} IPFS CID
 */
export async function pinFileToIPFS(buffer, fileName, options = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new PinataError(
      "Cannot pin an empty or invalid file buffer",
      400,
      "INVALID_PIN_INPUT"
    );
  }

  const safeName = typeof fileName === "string" ? fileName.trim() : "";
  if (!safeName) {
    throw new PinataError(
      "A valid file name is required for IPFS pinning",
      400,
      "INVALID_PIN_INPUT"
    );
  }

  const jwt = resolveJwt(options.jwt);
  const fetchFn = options.fetchFn || globalThis.fetch;
  const timeoutMs = getTimeoutMs(options.timeoutMs);

  const formData = new FormData();
  const blob = new Blob([buffer], {
    type: options.contentType || "application/octet-stream",
  });
  formData.append("file", blob, safeName);

  return executeWithTimeout(
    fetchFn,
    PINATA_PIN_FILE_URL,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}` },
      body: formData,
    },
    timeoutMs,
    (response, signal) => readPinResponseCid(response, signal, jwt)
  );
}

/**
 * Pin a JSON payload to IPFS via Pinata.
 * @param {Record<string, unknown>} jsonBody
 * @param {{ fetchFn?: typeof fetch, jwt?: string, timeoutMs?: number }} [options]
 * @returns {Promise<string>} IPFS CID
 */
export async function pinJSONToIPFS(jsonBody, options = {}) {
  if (!jsonBody || typeof jsonBody !== "object" || Array.isArray(jsonBody)) {
    throw new PinataError(
      "Metadata payload must be a JSON object",
      400,
      "INVALID_PIN_INPUT"
    );
  }

  const jwt = resolveJwt(options.jwt);
  const fetchFn = options.fetchFn || globalThis.fetch;
  const timeoutMs = getTimeoutMs(options.timeoutMs);

  return executeWithTimeout(
    fetchFn,
    PINATA_PIN_JSON_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify(jsonBody),
    },
    timeoutMs,
    (response, signal) => readPinResponseCid(response, signal, jwt)
  );
}

/**
 * Unpin an existing CID from Pinata.
 * Not called automatically during failed uploads to avoid removing shared pins.
 * @param {string} cid
 * @param {{ fetchFn?: typeof fetch, jwt?: string, timeoutMs?: number }} [options]
 * @returns {Promise<void>}
 */
export async function unpinFromIPFS(cid, options = {}) {
  if (!isValidCid(cid)) {
    throw new PinataError("Invalid IPFS CID for unpinning", 400, "INVALID_CID");
  }

  const jwt = resolveJwt(options.jwt);
  const fetchFn = options.fetchFn || globalThis.fetch;
  const timeoutMs = getTimeoutMs(options.timeoutMs);

  await executeWithTimeout(
    fetchFn,
    `${PINATA_UNPIN_BASE_URL}/${encodeURIComponent(cid.trim())}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${jwt}` },
    },
    timeoutMs,
    async (response, signal) => {
      if (!response.ok && response.status !== 404) {
        const errBody = await parseErrorBody(response, signal);
        throw classifyUpstreamStatus(response.status, errBody, jwt);
      }
    }
  );
}
