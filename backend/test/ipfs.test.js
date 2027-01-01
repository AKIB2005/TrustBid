import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import express from "express";
import { createUploadAssetBundle } from "../src/controllers/ipfsController.js";
import { createIpfsRouter } from "../src/routes/ipfsRoutes.js";
import {
  detectFileSignature,
  MAX_FILE_SIZE_BYTES,
  sanitizeFileName,
} from "../src/utils/fileValidation.js";
import {
  isValidCid,
  pinFileToIPFS,
  pinJSONToIPFS,
  unpinFromIPFS,
} from "../src/utils/pinata.js";

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const JPEG_EXIF_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10]);
const WEBP_HEADER = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1");
const PDF_HEADER = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "ascii");

const VALID_CID_1 = "QmPYAnGkq1HKViTxe8Eq8b7vR5mB9jifMt3Wzd8EyjgJmN";
const VALID_CID_2 = "Qmdn5StHBkkpLU5YkUkexFDTX5qUvzaF2aHbVz2hopJ17r";
const VALID_CID_3 = "QmbDS2quFkebxjfHrPq6ECb4F3HiskzAEixcm7bsu5xGt7";
const VALID_CID_META = "QmPcR73ERFjqb58fVaxqSPSJyDVdk8Rwvv2W2PSPgRbNf9";
const VALID_CID_V1 = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const VALID_CID_V1_UPPER = "BAFYBEIGDYRZT5SFP7UDM7HU76UH7Y26NF3EFUYLQABF3OCLGTQY55FBZDI";
const REGEX_SPOOF_CID_V0 = "QmA1Uk71s6xV1T8P3fP4Y9rS4bN7cM1eD5zH6jL8xP4gT3";
const REGEX_SPOOF_CID_V1 = "baaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const REGEX_SPOOF_CID_V1_UPPER = "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function createTestServer(pinDeps) {
  const app = express();
  app.use("/api/v1/ipfs", createIpfsRouter(createUploadAssetBundle(pinDeps)));
  // Mirror centralized error handler from src/server.js
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const statusCode = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";
    res.status(statusCode).json({
      status: "error",
      error: statusCode >= 500 ? "Internal Server Error" : "Request Error",
      message,
    });
  });
  return app;
}

async function withServer(app, fn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function mockFetchJson(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("fileValidation helpers", () => {
  test("detects valid JPEG (JFIF/EXIF), PNG, WebP, and PDF magic bytes", () => {
    assert.equal(detectFileSignature(JPEG_HEADER), "jpeg");
    assert.equal(detectFileSignature(JPEG_EXIF_HEADER), "jpeg");
    assert.equal(detectFileSignature(PNG_HEADER), "png");
    assert.equal(detectFileSignature(WEBP_HEADER), "webp");
    assert.equal(detectFileSignature(PDF_HEADER), "pdf");
    assert.equal(detectFileSignature(Buffer.from("%PDF-2.0\n")), "pdf");
  });

  test("rejects spoofed RIFF, invalid JPEG marker, malformed PDF, EXE, text, and empty buffers", () => {
    assert.equal(detectFileSignature(Buffer.from("RIFF\x24\x00\x00\x00WAVE")), null);
    assert.equal(detectFileSignature(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01])), null);
    assert.equal(detectFileSignature(Buffer.from("%PDF-bad")), null);
    assert.equal(detectFileSignature(Buffer.from("MZ\x90\x00fake-exe")), null);
    assert.equal(detectFileSignature(Buffer.from("hello world")), null);
    assert.equal(detectFileSignature(Buffer.alloc(0)), null);
  });

  test("sanitizeFileName strips path traversal, control chars, quotes, and semicolons", () => {
    assert.equal(sanitizeFileName("../../etc/watch.png"), "watch.png");
    assert.equal(sanitizeFileName("..\\nested\\cert.pdf"), "cert.pdf");
    assert.equal(
      sanitizeFileName('bad\r\n"quoted";file\x00name.jpg'),
      "badquotedfilename.jpg"
    );
  });
});

describe("pinata helpers", () => {
  test("isValidCid accepts valid CIDv0, lowercase/uppercase Base32 CIDv1 and rejects malformed or regex-spoofed CIDs", () => {
    assert.equal(isValidCid(VALID_CID_1), true);
    assert.equal(isValidCid(VALID_CID_2), true);
    assert.equal(isValidCid(VALID_CID_3), true);
    assert.equal(isValidCid(VALID_CID_META), true);
    assert.equal(isValidCid(VALID_CID_V1), true);
    assert.equal(isValidCid(VALID_CID_V1_UPPER), true);
    assert.equal(isValidCid(REGEX_SPOOF_CID_V0), false);
    assert.equal(isValidCid(REGEX_SPOOF_CID_V1), false);
    assert.equal(isValidCid(REGEX_SPOOF_CID_V1_UPPER), false);
    assert.equal(isValidCid("../etc/passwd"), false);
    assert.equal(isValidCid("QmShort"), false);
    assert.equal(isValidCid(""), false);
    assert.equal(isValidCid(null), false);
    assert.equal(isValidCid(12345), false);
  });

  test("accepts valid uppercase Base32 CIDv1 returned by Pinata", async () => {
    const cid = await pinFileToIPFS(PNG_HEADER, "watch.png", {
      jwt: "tok",
      fetchFn: async () => mockFetchJson(200, { IpfsHash: VALID_CID_V1_UPPER }),
    });
    assert.equal(cid, VALID_CID_V1_UPPER);
  });

  test("times out when response body reading stalls after headers are received", async () => {
    // Delayed JSON response body on 200 OK
    await assert.rejects(async () => {
      await pinFileToIPFS(PNG_HEADER, "slow-body.png", {
        jwt: "secret-test-jwt",
        timeoutMs: 25,
        fetchFn: async () => ({
          ok: true,
          status: 200,
          json: () =>
            new Promise((resolve) => {
              setTimeout(() => resolve({ IpfsHash: VALID_CID_1 }), 200);
            }),
        }),
      });
    }, (err) => err.statusCode === 504 && err.code === "PINATA_TIMEOUT");

    // Delayed error response body on 500
    await assert.rejects(async () => {
      await pinJSONToIPFS(
        { name: "Watch" },
        {
          jwt: "secret-test-jwt",
          timeoutMs: 25,
          fetchFn: async () => ({
            ok: false,
            status: 500,
            text: () =>
              new Promise((resolve) => {
                setTimeout(() => resolve("slow error body"), 200);
              }),
          }),
        }
      );
    }, (err) => err.statusCode === 504 && err.code === "PINATA_TIMEOUT");
  });

  test("rejects regex-matching but structurally invalid CIDs returned by Pinata", async () => {
    await assert.rejects(
      () =>
        pinFileToIPFS(PNG_HEADER, "watch.png", {
          jwt: "tok",
          fetchFn: async () => mockFetchJson(200, { IpfsHash: REGEX_SPOOF_CID_V0 }),
        }),
      (err) => err.statusCode === 502 && err.code === "PINATA_INVALID_RESPONSE"
    );

    await assert.rejects(
      () =>
        pinJSONToIPFS(
          { name: "Watch" },
          {
            jwt: "tok",
            fetchFn: async () => mockFetchJson(200, { IpfsHash: REGEX_SPOOF_CID_V1 }),
          }
        ),
      (err) => err.statusCode === 502 && err.code === "PINATA_INVALID_RESPONSE"
    );
  });

  test("pinFileToIPFS and pinJSONToIPFS use native fetch with Bearer JWT and return valid CID", async () => {
    const calls = [];
    async function mockFetch(url, init) {
      calls.push({ url, init });
      const cid = url.includes("pinFileToIPFS") ? VALID_CID_1 : VALID_CID_V1;
      return mockFetchJson(200, { IpfsHash: cid });
    }

    const fileCid = await pinFileToIPFS(PNG_HEADER, "photo.png", {
      fetchFn: mockFetch,
      jwt: "secret-test-jwt",
      timeoutMs: 5000,
      contentType: "image/png",
    });
    const jsonCid = await pinJSONToIPFS(
      { name: "Watch", description: "Vintage" },
      { fetchFn: mockFetch, jwt: "secret-test-jwt", timeoutMs: 5000 }
    );

    assert.equal(fileCid, VALID_CID_1);
    assert.equal(jsonCid, VALID_CID_V1);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].init.headers.Authorization, "Bearer secret-test-jwt");
    assert.ok(calls[0].init.body instanceof FormData);
    assert.equal(calls[1].init.headers["Content-Type"], "application/json");
    assert.ok(calls[0].init.signal instanceof AbortSignal);
  });

  test("pinFileToIPFS and pinJSONToIPFS reject empty buffers, blank filenames, and non-object JSON", async () => {
    await assert.rejects(
      () => pinFileToIPFS(Buffer.alloc(0), "a.png", { jwt: "tok" }),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () => pinFileToIPFS(PNG_HEADER, "   ", { jwt: "tok" }),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () => pinJSONToIPFS(["not", "object"], { jwt: "tok" }),
      (err) => err.statusCode === 400
    );
  });

  test("rejects missing or .env.example placeholder PINATA_JWT with 503", async () => {
    const savedJwt = process.env.PINATA_JWT;
    try {
      delete process.env.PINATA_JWT;
      await assert.rejects(
        () => pinJSONToIPFS({ a: 1 }, { fetchFn: async () => mockFetchJson(200, {}) }),
        (err) => err.statusCode === 503 && err.code === "PINATA_NOT_CONFIGURED"
      );

      process.env.PINATA_JWT = "your_pinata_jwt_token_here";
      await assert.rejects(
        () => pinFileToIPFS(PNG_HEADER, "a.png", { fetchFn: async () => mockFetchJson(200, {}) }),
        (err) => err.statusCode === 503 && err.code === "PINATA_NOT_CONFIGURED"
      );
    } finally {
      if (savedJwt !== undefined) {
        process.env.PINATA_JWT = savedJwt;
      } else {
        delete process.env.PINATA_JWT;
      }
    }
  });

  test("maps upstream 401, 429, secret-echo 500, invalid CID, network error, and timeout cleanly without leaking JWT", async () => {
    const secret = "super-secret-jwt-value";

    // 401 unauthorized
    await assert.rejects(
      () =>
        pinJSONToIPFS(
          { a: 1 },
          {
            jwt: secret,
            fetchFn: async () => mockFetchJson(401, { error: "Unauthorized" }),
          }
        ),
      (err) =>
        err.statusCode === 502 &&
        err.message === "Pinata authentication failed" &&
        !err.message.includes(secret)
    );

    // 429 rate limited
    await assert.rejects(
      () =>
        pinJSONToIPFS(
          { a: 1 },
          {
            jwt: secret,
            fetchFn: async () => mockFetchJson(429, { error: "Too many requests" }),
          }
        ),
      (err) => err.statusCode === 503 && err.code === "PINATA_RATE_LIMITED"
    );

    // 500 upstream secret scrub
    await assert.rejects(
      () =>
        pinFileToIPFS(PNG_HEADER, "a.png", {
          jwt: secret,
          fetchFn: async () =>
            mockFetchJson(500, {
              error: `Bad token ${secret} / Bearer abc.def.ghi`,
            }),
        }),
      (err) =>
        err.statusCode === 502 &&
        !err.message.includes(secret) &&
        !err.message.includes("abc.def.ghi")
    );

    // Invalid / malformed CID returned from Pinata
    await assert.rejects(
      () =>
        pinJSONToIPFS(
          { a: 1 },
          {
            jwt: secret,
            fetchFn: async () => mockFetchJson(200, { IpfsHash: "../bad-cid" }),
          }
        ),
      (err) => err.statusCode === 502 && err.code === "PINATA_INVALID_RESPONSE"
    );

    // Network failure
    await assert.rejects(
      () =>
        pinFileToIPFS(PNG_HEADER, "a.png", {
          jwt: secret,
          fetchFn: async () => {
            throw new TypeError("fetch failed");
          },
        }),
      (err) => err.statusCode === 502 && err.code === "PINATA_NETWORK_ERROR"
    );

    // AbortController timeout
    await assert.rejects(
      () =>
        pinFileToIPFS(PNG_HEADER, "a.png", {
          jwt: secret,
          timeoutMs: 15,
          fetchFn: (_url, init) =>
            new Promise((_resolve, reject) => {
              init.signal.addEventListener("abort", () => {
                const abortErr = new Error("The operation was aborted");
                abortErr.name = "AbortError";
                reject(abortErr);
              });
            }),
        }),
      (err) =>
        err.statusCode === 504 &&
        err.code === "PINATA_TIMEOUT" &&
        !err.message.includes(secret)
    );
  });

  test("unpinFromIPFS validates CID, sends DELETE, and treats 404 as non-fatal", async () => {
    await assert.rejects(
      () => unpinFromIPFS("invalid-cid", { jwt: "tok" }),
      (err) => err.statusCode === 400 && err.code === "INVALID_CID"
    );

    const calls = [];
    await unpinFromIPFS(VALID_CID_1, {
      jwt: "secret-tok",
      fetchFn: async (url, init) => {
        calls.push({ url, init });
        return new Response(null, { status: 200 });
      },
    });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith(`/pinning/unpin/${VALID_CID_1}`));
    assert.equal(calls[0].init.method, "DELETE");

    // 404 is treated as already unpinned during cleanup
    await unpinFromIPFS(VALID_CID_2, {
      jwt: "secret-tok",
      fetchFn: async () => new Response(null, { status: 404 }),
    });
  });

  test("strips accidental Bearer prefix from PINATA_JWT and rejects malformed JSON body", async () => {
    let seenAuth = "";
    const cid = await pinJSONToIPFS(
      { ok: true },
      {
        jwt: "Bearer my-clean-token",
        fetchFn: async (_url, init) => {
          seenAuth = init.headers.Authorization;
          return mockFetchJson(200, { IpfsHash: VALID_CID_1 });
        },
      }
    );
    assert.equal(cid, VALID_CID_1);
    assert.equal(seenAuth, "Bearer my-clean-token");

    await assert.rejects(
      () =>
        pinFileToIPFS(PNG_HEADER, "a.png", {
          jwt: "tok",
          fetchFn: async () =>
            new Response("not-json", {
              status: 200,
              headers: { "Content-Type": "text/plain" },
            }),
        }),
      (err) => err.statusCode === 502 && err.code === "PINATA_INVALID_RESPONSE"
    );
  });
});

describe("POST /api/v1/ipfs/upload", () => {
  let appFromServer;

  before(async () => {
    process.env.NODE_ENV = "test";
    const mod = await import("../src/server.js");
    appFromServer = mod.default;
  });

  after(() => {
    delete process.env.NODE_ENV;
  });

  test("server.js mounts /api/v1/ipfs/upload and rejects non-multipart requests with 400 (not 404)", async () => {
    await withServer(appFromServer, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Test" }),
      });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.status, "error");
    });
  });

  test("uploads all 3 files and pins ERC-721 metadata JSON with 201 Created", async () => {
    const pinnedFiles = [];
    let pinnedMetadata = null;
    const unpinned = [];
    const app = createTestServer({
      async pinFileToIPFS(buffer, fileName) {
        pinnedFiles.push({ fileName, size: buffer.length });
        return {
          "watch.png": VALID_CID_1,
          "cert.pdf": VALID_CID_2,
          "report.webp": VALID_CID_3,
        }[fileName];
      },
      async pinJSONToIPFS(metadata) {
        pinnedMetadata = metadata;
        return VALID_CID_META;
      },
      async unpinFromIPFS(cid) {
        unpinned.push(cid);
      },
    });

    await withServer(app, async (baseUrl) => {
      const form = new FormData();
      form.append("name", "  Rolex Submariner 1968  ");
      form.append("description", "  Authenticated vintage timepiece.  ");
      form.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      form.append(
        "certificate",
        new Blob([PDF_HEADER], { type: "application/pdf" }),
        "cert.pdf"
      );
      form.append(
        "inspectionReport",
        new Blob([WEBP_HEADER], { type: "image/webp" }),
        "report.webp"
      );

      const res = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        body: form,
      });
      assert.equal(res.status, 201);
      const body = await res.json();
      assert.deepEqual(body, {
        status: "success",
        metadataCID: VALID_CID_META,
        metadataURI: `ipfs://${VALID_CID_META}`,
      });
      assert.deepEqual(pinnedMetadata, {
        name: "Rolex Submariner 1968",
        description: "Authenticated vintage timepiece.",
        image: `ipfs://${VALID_CID_1}`,
        certificate: `ipfs://${VALID_CID_2}`,
        inspectionReport: `ipfs://${VALID_CID_3}`,
      });
      assert.equal(pinnedFiles.length, 3);
      assert.deepEqual(unpinned, []);
    });
  });

  test("allows image-only upload and sets optional documents to null", async () => {
    let pinnedMetadata = null;
    const app = createTestServer({
      async pinFileToIPFS() {
        return VALID_CID_1;
      },
      async pinJSONToIPFS(metadata) {
        pinnedMetadata = metadata;
        return VALID_CID_META;
      },
    });

    await withServer(app, async (baseUrl) => {
      const form = new FormData();
      form.append("name", "A".repeat(100));
      form.append("description", "B".repeat(2000));
      form.append("image", new Blob([JPEG_HEADER], { type: "image/jpeg" }), "asset.jpg");

      const res = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        body: form,
      });
      assert.equal(res.status, 201);
      assert.deepEqual(pinnedMetadata, {
        name: "A".repeat(100),
        description: "B".repeat(2000),
        image: `ipfs://${VALID_CID_1}`,
        certificate: null,
        inspectionReport: null,
      });
    });
  });

  test("rejects missing, whitespace, overlong, or duplicate text inputs with 400", async () => {
    let pinCalls = 0;
    const app = createTestServer({
      async pinFileToIPFS() {
        pinCalls += 1;
        return VALID_CID_1;
      },
      async pinJSONToIPFS() {
        pinCalls += 1;
        return VALID_CID_META;
      },
    });

    await withServer(app, async (baseUrl) => {
      const cases = [
        () => {
          const f = new FormData();
          f.append("name", "   ");
          f.append("description", "Valid");
          f.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "a.png");
          return f;
        },
        () => {
          const f = new FormData();
          f.append("name", "A".repeat(101));
          f.append("description", "Valid");
          f.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "a.png");
          return f;
        },
        () => {
          const f = new FormData();
          f.append("name", "Valid");
          f.append("description", "B".repeat(2001));
          f.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "a.png");
          return f;
        },
        () => {
          const f = new FormData();
          f.append("name", "First");
          f.append("name", "Second");
          f.append("description", "Valid");
          f.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "a.png");
          return f;
        },
        () => {
          const f = new FormData();
          f.append("name", "Valid");
          f.append("description", "Missing image");
          return f;
        },
      ];

      for (const buildForm of cases) {
        const res = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
          method: "POST",
          body: buildForm(),
        });
        assert.equal(res.status, 400);
      }

      assert.equal(pinCalls, 0);
    });
  });

  test("rejects 0-byte, >5 MB, spoofed magic-byte, PDF-as-image, duplicate, and unexpected fields", async () => {
    let pinCalls = 0;
    const app = createTestServer({
      async pinFileToIPFS() {
        pinCalls += 1;
        return VALID_CID_1;
      },
      async pinJSONToIPFS() {
        pinCalls += 1;
        return VALID_CID_META;
      },
    });

    await withServer(app, async (baseUrl) => {
      const emptyForm = new FormData();
      emptyForm.append("name", "Item");
      emptyForm.append("description", "Empty file");
      emptyForm.append("image", new Blob([], { type: "image/png" }), "empty.png");
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: emptyForm })).status,
        400
      );

      const bigForm = new FormData();
      bigForm.append("name", "Item");
      bigForm.append("description", "Too big");
      const tooBig = Buffer.concat([
        PNG_HEADER,
        Buffer.alloc(MAX_FILE_SIZE_BYTES + 1 - PNG_HEADER.length),
      ]);
      bigForm.append("image", new Blob([tooBig], { type: "image/png" }), "big.png");
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: bigForm })).status,
        400
      );

      const spoofForm = new FormData();
      spoofForm.append("name", "Item");
      spoofForm.append("description", "Spoofed");
      spoofForm.append(
        "image",
        new Blob([Buffer.from("MZ\x90\x00not-a-png")], { type: "image/png" }),
        "spoof.png"
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: spoofForm })).status,
        400
      );

      const pdfImageForm = new FormData();
      pdfImageForm.append("name", "Item");
      pdfImageForm.append("description", "PDF in image");
      pdfImageForm.append(
        "image",
        new Blob([PDF_HEADER], { type: "application/pdf" }),
        "doc.pdf"
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: pdfImageForm })).status,
        400
      );

      const dupForm = new FormData();
      dupForm.append("name", "Item");
      dupForm.append("description", "Duplicate image");
      dupForm.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "one.png");
      dupForm.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "two.png");
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: dupForm })).status,
        400
      );

      const extraForm = new FormData();
      extraForm.append("name", "Item");
      extraForm.append("description", "Extra field");
      extraForm.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "one.png");
      extraForm.append(
        "extraDoc",
        new Blob([PDF_HEADER], { type: "application/pdf" }),
        "extra.pdf"
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: extraForm })).status,
        400
      );

      const crossSpoof = new FormData();
      crossSpoof.append("name", "Item");
      crossSpoof.append("description", "JPEG disguised as PNG");
      crossSpoof.append(
        "image",
        new Blob([JPEG_HEADER], { type: "image/png" }),
        "disguised.png"
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: crossSpoof })).status,
        400
      );

      const textDocForm = new FormData();
      textDocForm.append("name", "Item");
      textDocForm.append("description", "Text in certificate");
      textDocForm.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "ok.png");
      textDocForm.append("certificate", "https://example.com/not-a-file.pdf");
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: textDocForm })).status,
        400
      );

      const badBoundaryRes = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        headers: { "Content-Type": "multipart/form-data" },
        body: "not-valid-multipart",
      });
      assert.equal(badBoundaryRes.status, 400);

      assert.equal(pinCalls, 0);
    });
  });

  test("accepts exact 5 MB file, sanitized filename, uppercase extension, and single optional inspectionReport", async () => {
    let pinnedMetadata = null;
    const pinnedNames = [];
    const app = createTestServer({
      async pinFileToIPFS(_buffer, fileName) {
        pinnedNames.push(fileName);
        return fileName.endsWith(".PNG") ? VALID_CID_1 : VALID_CID_2;
      },
      async pinJSONToIPFS(metadata) {
        pinnedMetadata = metadata;
        return VALID_CID_META;
      },
    });

    await withServer(app, async (baseUrl) => {
      const exactFiveMb = Buffer.concat([
        PNG_HEADER,
        Buffer.alloc(MAX_FILE_SIZE_BYTES - PNG_HEADER.length),
      ]);
      const form = new FormData();
      form.append("name", "Exact 5MB Asset");
      form.append("description", "Tests exact size boundary and sanitized name.");
      form.append(
        "image",
        new Blob([exactFiveMb], { type: "IMAGE/PNG" }),
        "..\\nested\\Photo.PNG"
      );
      form.append(
        "inspectionReport",
        new Blob([PDF_HEADER], { type: "application/pdf" }),
        "report.PDF"
      );

      const res = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        body: form,
      });
      assert.equal(res.status, 201);
      assert.deepEqual(pinnedNames, ["Photo.PNG", "report.PDF"]);
      assert.deepEqual(pinnedMetadata, {
        name: "Exact 5MB Asset",
        description: "Tests exact size boundary and sanitized name.",
        image: `ipfs://${VALID_CID_1}`,
        certificate: null,
        inspectionReport: `ipfs://${VALID_CID_2}`,
      });
    });
  });

  test("does not unpin previously uploaded files when metadata JSON pinning fails", async () => {
    const activePins = new Set([VALID_CID_1]);
    const unpinned = [];
    const app = createTestServer({
      async pinFileToIPFS(_buffer, fileName) {
        const cid = fileName === "watch.png" ? VALID_CID_1 : VALID_CID_2;
        activePins.add(cid);
        return cid;
      },
      async pinJSONToIPFS() {
        const err = new Error("Pinata request timed out");
        err.statusCode = 504;
        throw err;
      },
      async unpinFromIPFS(cid) {
        unpinned.push(cid);
        activePins.delete(cid);
      },
    });

    await withServer(app, async (baseUrl) => {
      const form = new FormData();
      form.append("name", "Watch");
      form.append("description", "Metadata failure should not unpin files");
      form.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      form.append("certificate", new Blob([PDF_HEADER], { type: "application/pdf" }), "cert.pdf");

      const res = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        body: form,
      });
      assert.equal(res.status, 504);
      const body = await res.json();
      assert.equal(body.status, "error");
      assert.equal(body.message, "Pinata request timed out");
      assert.deepEqual(unpinned, []);
      assert.equal(activePins.has(VALID_CID_1), true);
      assert.equal(activePins.has(VALID_CID_2), true);
    });
  });

  test("does not unpin resolved parallel files or pin metadata when one file upload fails", async () => {
    const activePins = new Set([VALID_CID_1]);
    const unpinned = [];
    let metadataPinCalled = false;
    const app = createTestServer({
      async pinFileToIPFS(_buffer, fileName) {
        if (fileName === "cert.pdf") {
          const err = new Error("Upstream Pinata failure");
          err.statusCode = 502;
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
        activePins.add(VALID_CID_1);
        return VALID_CID_1;
      },
      async pinJSONToIPFS() {
        metadataPinCalled = true;
        return VALID_CID_META;
      },
      async unpinFromIPFS(cid) {
        unpinned.push(cid);
        activePins.delete(cid);
      },
    });

    await withServer(app, async (baseUrl) => {
      const form = new FormData();
      form.append("name", "Watch");
      form.append("description", "Partial parallel failure test");
      form.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      form.append("certificate", new Blob([PDF_HEADER], { type: "application/pdf" }), "cert.pdf");

      const res = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        body: form,
      });
      assert.equal(res.status, 502);
      const body = await res.json();
      assert.equal(body.message, "Upstream Pinata failure");
      assert.equal(metadataPinCalled, false);
      assert.deepEqual(unpinned, []);
      assert.equal(activePins.has(VALID_CID_1), true);
    });
  });

  test("failed upload with an identical previously pinned file leaves existing asset unaffected", async () => {
    const existingPins = new Set();
    const unpinned = [];
    let failNextMetadata = false;
    const app = createTestServer({
      async pinFileToIPFS() {
        existingPins.add(VALID_CID_1);
        return VALID_CID_1;
      },
      async pinJSONToIPFS() {
        if (failNextMetadata) {
          const err = new Error("Metadata pinning failed");
          err.statusCode = 502;
          throw err;
        }
        existingPins.add(VALID_CID_META);
        return VALID_CID_META;
      },
      async unpinFromIPFS(cid) {
        unpinned.push(cid);
        existingPins.delete(cid);
      },
    });

    await withServer(app, async (baseUrl) => {
      // First upload succeeds and pins VALID_CID_1 + VALID_CID_META
      const firstForm = new FormData();
      firstForm.append("name", "First Watch");
      firstForm.append("description", "Original listing");
      firstForm.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      const firstRes = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        body: firstForm,
      });
      assert.equal(firstRes.status, 201);
      assert.equal(existingPins.has(VALID_CID_1), true);
      assert.equal(existingPins.has(VALID_CID_META), true);

      // Second upload uses identical image bytes (same CID) and fails on metadata
      failNextMetadata = true;
      const secondForm = new FormData();
      secondForm.append("name", "Second Watch");
      secondForm.append("description", "Duplicate image, failing metadata");
      secondForm.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      const secondRes = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
        method: "POST",
        body: secondForm,
      });
      assert.equal(secondRes.status, 502);
      assert.deepEqual(unpinned, []);
      assert.equal(existingPins.has(VALID_CID_1), true);
      assert.equal(existingPins.has(VALID_CID_META), true);
    });
  });

  test("rejects spoofed optional documents and MIME/extension mismatches with 400", async () => {
    let pinCalls = 0;
    const app = createTestServer({
      async pinFileToIPFS() {
        pinCalls += 1;
        return VALID_CID_1;
      },
      async pinJSONToIPFS() {
        pinCalls += 1;
        return VALID_CID_META;
      },
    });

    await withServer(app, async (baseUrl) => {
      // Spoofed ZIP bytes inside certificate.pdf
      const badCert = new FormData();
      badCert.append("name", "Watch");
      badCert.append("description", "Spoofed optional cert");
      badCert.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      badCert.append(
        "certificate",
        new Blob([Buffer.from("PK\x03\x04fake-zip")], { type: "application/pdf" }),
        "cert.pdf"
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: badCert })).status,
        400
      );

      // Valid PDF bytes uploaded with .png extension in inspectionReport
      const badExt = new FormData();
      badExt.append("name", "Watch");
      badExt.append("description", "Extension mismatch in report");
      badExt.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      badExt.append(
        "inspectionReport",
        new Blob([PDF_HEADER], { type: "application/pdf" }),
        "report.png"
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: badExt })).status,
        400
      );

      assert.equal(pinCalls, 0);
    });
  });

  test("rejects multipart field count and oversized text field limits with 400", async () => {
    let pinCalls = 0;
    const app = createTestServer({
      async pinFileToIPFS() {
        pinCalls += 1;
        return VALID_CID_1;
      },
    });

    await withServer(app, async (baseUrl) => {
      // >10 non-file text fields hits Multer LIMIT_FIELD_COUNT -> 400
      const manyFields = new FormData();
      manyFields.append("name", "Watch");
      manyFields.append("description", "Too many text fields");
      manyFields.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      for (let i = 0; i < 10; i += 1) {
        manyFields.append(`extra_${i}`, "val");
      }
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: manyFields })).status,
        400
      );

      // >16 KB single text field hits Multer LIMIT_FIELD_VALUE -> 400
      const giantField = new FormData();
      giantField.append("name", "Watch");
      giantField.append("description", "X".repeat(20 * 1024));
      giantField.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");
      assert.equal(
        (await fetch(`${baseUrl}/api/v1/ipfs/upload`, { method: "POST", body: giantField })).status,
        400
      );

      assert.equal(pinCalls, 0);
    });
  });

  test("live server returns safe 503 when PINATA_JWT is missing without exposing secrets", async () => {
    const savedJwt = process.env.PINATA_JWT;
    delete process.env.PINATA_JWT;
    try {
      await withServer(appFromServer, async (baseUrl) => {
        const form = new FormData();
        form.append("name", "Watch");
        form.append("description", "Missing JWT check");
        form.append("image", new Blob([PNG_HEADER], { type: "image/png" }), "watch.png");

        const res = await fetch(`${baseUrl}/api/v1/ipfs/upload`, {
          method: "POST",
          body: form,
        });
        assert.equal(res.status, 503);
        const body = await res.json();
        assert.equal(body.status, "error");
        assert.equal(body.message, "Pinata service is not configured");
      });
    } finally {
      if (savedJwt !== undefined) {
        process.env.PINATA_JWT = savedJwt;
      }
    }
  });
});
