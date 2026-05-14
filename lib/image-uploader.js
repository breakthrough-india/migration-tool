const { R2ImageUploader } = require("./r2-uploader");
const { MediaWorkerImageUploader } = require("./media-worker-uploader");

function createImageUploader(config, logger) {
  const mode = String(config.image_upload_mode || process.env.IMAGE_UPLOAD_MODE || "media-worker").toLowerCase();

  if (mode === "none") {
    return {
      enabled: false,
      uploadUrl: async (sourceUrl) => sourceUrl
    };
  }

  if (mode === "r2") {
    return new R2ImageUploader(config, logger);
  }

  return new MediaWorkerImageUploader(config, logger);
}

module.exports = {
  createImageUploader
};
