const crypto = require("crypto");
const path = require("path");
const axios = require("axios");

class R2ImageUploader {
  constructor(config, logger) {
    this.logger = logger;
    this.accountId = getSetting(config, "r2_account_id", "R2_ACCOUNT_ID");
    this.accessKeyId = getSetting(config, "r2_access_key_id", "R2_ACCESS_KEY_ID");
    this.secretAccessKey = getSetting(config, "r2_secret_access_key", "R2_SECRET_ACCESS_KEY");
    this.bucket = getSetting(config, "r2_bucket_name", "R2_BUCKET_NAME");
    this.publicBaseUrl = trimTrailingSlash(getSetting(config, "r2_public_base_url", "R2_PUBLIC_BASE_URL"));
    this.keyPrefix = trimSlashes(getSetting(config, "r2_key_prefix", "R2_KEY_PREFIX") || "wordpress");
    this.timeout = Number(config.r2_upload_timeout || 30000);
    this.cache = new Map();

    const required = {
      R2_ACCOUNT_ID: this.accountId,
      R2_ACCESS_KEY_ID: this.accessKeyId,
      R2_SECRET_ACCESS_KEY: this.secretAccessKey,
      R2_BUCKET_NAME: this.bucket,
      R2_PUBLIC_BASE_URL: this.publicBaseUrl
    };
    const missing = Object.entries(required)
      .filter(([, value]) => !value)
      .map(([name]) => name);

    this.enabled = missing.length === 0;
    if (missing.length > 0) {
      this.logger.warn(`R2 image upload disabled; missing ${missing.join(", ")}`);
    }
  }

  async uploadUrl(sourceUrl, itemSlug) {
    if (!sourceUrl || !this.enabled) {
      return sourceUrl;
    }

    if (!/^https?:\/\//i.test(sourceUrl)) {
      return sourceUrl;
    }

    if (this.cache.has(sourceUrl)) {
      return this.cache.get(sourceUrl);
    }

    const objectKey = this.buildObjectKey(sourceUrl, itemSlug);
    const image = await this.downloadImage(sourceUrl);
    await this.uploadObject(objectKey, image.body, image.contentType);

    const publicUrl = `${this.publicBaseUrl}/${encodeKey(objectKey)}`;
    this.cache.set(sourceUrl, publicUrl);
    return publicUrl;
  }

  buildObjectKey(sourceUrl, itemSlug) {
    const url = new URL(sourceUrl);
    const sourceName = path.posix.basename(url.pathname) || "image";
    const extension = path.posix.extname(sourceName);
    const baseName = extension ? sourceName.slice(0, -extension.length) : sourceName;
    const hash = crypto.createHash("sha256").update(sourceUrl).digest("hex").slice(0, 12);
    const fileName = `${hash}-${safeKeySegment(baseName || "image")}${safeExtension(extension)}`;
    const parts = [this.keyPrefix, safeKeySegment(itemSlug || "content"), fileName].filter(Boolean);

    return parts.join("/");
  }

  async downloadImage(sourceUrl) {
    const response = await axios.get(sourceUrl, {
      responseType: "arraybuffer",
      timeout: this.timeout
    });

    return {
      body: Buffer.from(response.data),
      contentType: response.headers["content-type"] || "application/octet-stream"
    };
  }

  async uploadObject(objectKey, body, contentType) {
    const payloadHash = sha256Hex(body);
    const now = new Date();
    const amzDate = toAmzDate(now);
    const dateStamp = amzDate.slice(0, 8);
    const host = `${this.accountId}.r2.cloudflarestorage.com`;
    const canonicalUri = `/${this.bucket}/${encodeKey(objectKey)}`;
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalHeaders = [
      `host:${host}`,
      `x-amz-content-sha256:${payloadHash}`,
      `x-amz-date:${amzDate}`
    ].join("\n") + "\n";
    const canonicalRequest = [
      "PUT",
      canonicalUri,
      "",
      canonicalHeaders,
      signedHeaders,
      payloadHash
    ].join("\n");
    const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest)
    ].join("\n");
    const signingKey = getSigningKey(this.secretAccessKey, dateStamp);
    const signature = hmacHex(signingKey, stringToSign);
    const authorization = [
      "AWS4-HMAC-SHA256 ",
      `Credential=${this.accessKeyId}/${credentialScope}, `,
      `SignedHeaders=${signedHeaders}, `,
      `Signature=${signature}`
    ].join("");

    await axios.put(`https://${host}${canonicalUri}`, body, {
      timeout: this.timeout,
      headers: {
        Authorization: authorization,
        "Content-Type": contentType,
        "Content-Length": body.length,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate
      }
    });
  }
}

function getSetting(config, configKey, envKey) {
  return process.env[envKey] || config[configKey] || "";
}

function safeKeySegment(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .toLowerCase() || "item";
}

function safeExtension(extension) {
  const clean = String(extension || "").toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(clean) ? clean : "";
}

function encodeKey(key) {
  return String(key)
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function trimTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

function trimSlashes(value) {
  return String(value || "").replace(/^\/+|\/+$/g, "");
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hmac(key, value) {
  return crypto.createHmac("sha256", key).update(value).digest();
}

function hmacHex(key, value) {
  return crypto.createHmac("sha256", key).update(value).digest("hex");
}

function getSigningKey(secretAccessKey, dateStamp) {
  const dateKey = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = hmac(dateKey, "auto");
  const serviceKey = hmac(regionKey, "s3");
  return hmac(serviceKey, "aws4_request");
}

function toAmzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

module.exports = {
  R2ImageUploader
};
