const path = require("path");
const axios = require("axios");

class MediaWorkerImageUploader {
  constructor(config, logger) {
    this.logger = logger;
    this.mediaWorkerUrl = normalizeBaseUrl(getSetting(config, "media_worker_url", "MEDIA_WORKER_URL"));
    this.token = getSetting(config, "media_worker_token", "MEDIA_WORKER_TOKEN") ||
      process.env.GITHUB_TOKEN ||
      "";
    this.timeout = Number(config.media_worker_timeout || 30000);
    this.cache = new Map();
    this.enabled = Boolean(this.mediaWorkerUrl && this.token);

    if (!this.enabled) {
      this.logger.warn("Media worker image upload disabled; missing MEDIA_WORKER_URL or MEDIA_WORKER_TOKEN");
    }
  }

  async uploadUrl(sourceUrl) {
    if (!sourceUrl || !this.enabled || !/^https?:\/\//i.test(sourceUrl)) {
      return sourceUrl;
    }

    if (this.cache.has(sourceUrl)) {
      return this.cache.get(sourceUrl);
    }

    const image = await this.downloadImage(sourceUrl);
    const formData = new FormData();
    formData.append("file", new Blob([image.body], { type: image.contentType }), image.filename);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeout);
    try {
      const response = await fetch(`${this.mediaWorkerUrl}/media/upload`, {
        method: "POST",
        headers: {
          Authorization: `token ${this.token}`
        },
        body: formData,
        signal: controller.signal
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }

      const publicUrl = data.publicUrl || data.url;
      if (!publicUrl) {
        throw new Error("Media worker response did not include publicUrl");
      }

      this.cache.set(sourceUrl, publicUrl);
      return publicUrl;
    } finally {
      clearTimeout(timeout);
    }
  }

  async downloadImage(sourceUrl) {
    const response = await axios.get(sourceUrl, {
      responseType: "arraybuffer",
      timeout: this.timeout
    });

    return {
      body: Buffer.from(response.data),
      contentType: response.headers["content-type"] || "application/octet-stream",
      filename: getFilename(sourceUrl, response.headers["content-type"])
    };
  }
}

function getSetting(config, configKey, envKey) {
  return process.env[envKey] || config[configKey] || "";
}

function normalizeBaseUrl(value) {
  const raw = String(value || "").trim().replace(/\/+$/, "");
  if (!raw) return "";
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

function getFilename(sourceUrl, contentType) {
  try {
    const url = new URL(sourceUrl);
    const base = path.posix.basename(url.pathname);
    if (base && base.includes(".")) return base;
  } catch {
    // fall through
  }

  const ext = String(contentType || "").split(";")[0].split("/")[1] || "bin";
  return `wordpress-image.${ext}`;
}

module.exports = {
  MediaWorkerImageUploader
};
