require("dotenv").config({ quiet: true });

const path = require("path");
const fs = require("fs-extra");
const YAML = require("yaml");
const config = require("./config.json");
const WordPressApi = require("./lib/wordpress-api");
const { buildMarkdown } = require("./lib/markdown-builder");
const { buildFrontmatter } = require("./lib/frontmatter-generator");
const { detectLanguage, getLanguageFormatting } = require("./lib/language");
const { createImageUploader } = require("./lib/image-uploader");
const { writeBundle } = require("./lib/bundle-writer");
const ConversionHistory = require("./lib/conversion-history");

const logger = {
  info: (message) => console.log(`[info] ${message}`),
  warn: (message) => console.warn(`[warn] ${message}`),
  error: (message) => console.error(`[error] ${message}`)
};

async function main() {
  if (!process.argv[2] || !process.argv[3]) {
    logger.error('Usage: node converter.js <input.json> <output-directory>');
    process.exitCode = 1;
    process.exit(1);
  }

  const runtimeConfig = {
    ...config,
    input_json: process.argv[2],
    output_base: process.argv[3]
  };

  const inputPath = path.resolve(runtimeConfig.input_json);
  const outputBase = path.resolve(runtimeConfig.output_base);
  runtimeConfig.output_base = outputBase;
  const hugoSection = path.basename(outputBase);  // Extract section name (e.g., 'articles' or 'news')

  logger.info(`Reading WordPress content from ${inputPath}`);
  const items = await readContentItems(inputPath);
  const contentSummary = summarizeContentTypes(items);
  const api = new WordPressApi(runtimeConfig, logger);
  const imageUploader = createImageUploader(runtimeConfig, logger);
  const history = await new ConversionHistory(path.join(outputBase, "..", "conversion-history.json")).load();
  const report = {
    total: items.length,
    contentTypes: contentSummary,
    successful: [],
    failed: [],
    skipped: [],
    warnings: []
  };

  await fs.ensureDir(outputBase);

  for (const item of items) {
    const contentType = getContentType(item);
    const label = item.slug || `${contentType}-${item.id || "unknown"}`;

    if (history.isConverted(item.id, contentType)) {
      const record = history.getRecord(item.id, contentType);
      report.skipped.push(`${label}: already converted on ${new Date(record.convertedAt).toLocaleDateString()}`);
      logger.info(`Skipped ${label} (already converted)`);
      continue;
    }

    try {
      validateContentItem(item);

      let imageUrl = extractYoastImage(item);
      if (!imageUrl && item.featured_media) {
        imageUrl = await api.getImageUrl(item.featured_media);
      }

      if (!imageUrl) {
        report.warnings.push(`${label}: no featured image URL available`);
      }

      imageUrl = await uploadImageUrl(imageUploader, imageUrl, label, report);
      const contentHtml = await uploadContentImages(
        item.content && item.content.rendered,
        imageUploader,
        label,
        report
      );

      const language = detectLanguage(item);
      const languageFormatting = getLanguageFormatting(language, runtimeConfig);
      const markdown = applyLanguageFormatting(
        buildMarkdown(contentHtml),
        languageFormatting
      );
      const frontmatter = buildFrontmatter(item, imageUrl, runtimeConfig, {
        language,
        languageFormatting
      });
      validateOutput(frontmatter, markdown, imageUrl);

      const result = await writeBundle(item, frontmatter, markdown, runtimeConfig);
      report.successful.push(result.slug);
      history.addRecord(item.id, contentType, result.slug, hugoSection, result.filePath);
      logger.info(`Wrote ${result.filePath}`);
    } catch (error) {
      report.failed.push(`${label}: ${error.message}`);
      logger.error(`${label}: ${error.message}`);
    }
  }

  await history.save();
  await writeReport(report, outputBase);
  printSummary(report, outputBase);

  if (report.failed.length > 0) {
    process.exitCode = 1;
  }
}

async function readContentItems(inputPath) {
  const raw = await fs.readFile(inputPath, "utf8");
  const items = JSON.parse(raw);

  if (!Array.isArray(items)) {
    throw new Error("Input JSON must be an array of WordPress posts or pages");
  }

  return items;
}

function validateContentItem(item) {
  if (!item || typeof item !== "object") {
    throw new Error("Invalid WordPress content object");
  }

  const contentType = getContentType(item);
  if (!["post", "page"].includes(contentType)) {
    throw new Error(`Unsupported WordPress content type: ${contentType}`);
  }

  if (!item.content || typeof item.content.rendered !== "string") {
    throw new Error("Missing content.rendered");
  }
}

function getContentType(item) {
  return item && item.type ? String(item.type).toLowerCase() : "post";
}

function summarizeContentTypes(items) {
  return items.reduce((summary, item) => {
    const contentType = getContentType(item);
    summary[contentType] = (summary[contentType] || 0) + 1;
    return summary;
  }, {});
}

function extractYoastImage(post) {
  const images = post.yoast_head_json && post.yoast_head_json.og_image;
  if (Array.isArray(images) && images[0] && images[0].url) {
    return images[0].url;
  }

  return null;
}

async function uploadImageUrl(imageUploader, imageUrl, label, report) {
  if (!imageUrl) {
    return imageUrl;
  }

  try {
    return await imageUploader.uploadUrl(imageUrl, label);
  } catch (error) {
    report.warnings.push(`${label}: failed to upload featured image: ${error.message}`);
    return imageUrl;
  }
}

async function uploadContentImages(html, imageUploader, label, report) {
  const sourceHtml = String(html || "");
  const imageUrls = extractImageUrls(sourceHtml);

  if (imageUrls.length === 0) {
    return sourceHtml;
  }

  const replacements = new Map();
  for (const imageUrl of imageUrls) {
    try {
      replacements.set(imageUrl, await imageUploader.uploadUrl(imageUrl, label));
    } catch (error) {
      report.warnings.push(`${label}: failed to upload content image ${imageUrl}: ${error.message}`);
      replacements.set(imageUrl, imageUrl);
    }
  }

  return replaceImageUrls(sourceHtml, replacements);
}

function extractImageUrls(html) {
  const urls = new Set();
  const imageSourcePattern = /<img\b[^>]*\bsrc=(["'])(.*?)\1/gi;
  let match;

  while ((match = imageSourcePattern.exec(html)) !== null) {
    if (match[2]) {
      urls.add(match[2]);
    }
  }

  return Array.from(urls);
}

function replaceImageUrls(html, replacements) {
  return String(html || "").replace(/(<img\b[^>]*\bsrc=)(["'])(.*?)\2/gi, (match, prefix, quote, src) => {
    const replacement = replacements.get(src);
    return replacement ? `${prefix}${quote}${replacement}${quote}` : match;
  });
}

function validateOutput(frontmatter, markdown, imageUrl) {
  const yamlBlock = frontmatter.replace(/^---\n/, "").replace(/\n---$/, "");
  YAML.parse(yamlBlock);

  if (/style\s*=|class\s*=/i.test(markdown)) {
    throw new Error("Output still contains style or class attributes");
  }

  if (imageUrl && !/^https?:\/\/\S+$/i.test(imageUrl)) {
    throw new Error(`Invalid image URL: ${imageUrl}`);
  }
}

function applyLanguageFormatting(markdown, languageFormatting) {
  if (!languageFormatting || !languageFormatting.styleBlock) {
    return markdown;
  }

  return `${languageFormatting.styleBlock}\n\n${markdown}`;
}

async function writeReport(report, outputBase) {
  const lines = [
    "Conversion Report",
    "=================",
    `Total items: ${report.total}`,
    `Content types: ${formatContentTypes(report.contentTypes)}`,
    `Successful: ${report.successful.length}`,
    `Skipped: ${report.skipped.length}`,
    `Failed: ${report.failed.length}`,
    "",
    "Passed:",
    ...formatList(report.successful),
    "",
    "Skipped:",
    ...formatList(report.skipped),
    "",
    "Failed:",
    ...formatList(report.failed),
    "",
    "Warnings:",
    ...formatList(report.warnings)
  ];

  await fs.writeFile(path.join(outputBase, "conversion-report.txt"), `${lines.join("\n")}\n`, "utf8");
}

function formatList(items) {
  return items.length > 0 ? items.map((item) => `- ${item}`) : ["- None"];
}

function formatContentTypes(contentTypes) {
  const entries = Object.entries(contentTypes || {});
  if (entries.length === 0) {
    return "none";
  }

  return entries.map(([type, count]) => `${type}=${count}`).join(", ");
}

function printSummary(report, outputBase) {
  logger.info(`Conversion complete: ${report.successful.length}/${report.total} items written, ${report.skipped.length} skipped`);
  logger.info(`Report: ${path.join(outputBase, "conversion-report.txt")}`);
}

main().catch((error) => {
  logger.error(error.stack || error.message);
  process.exitCode = 1;
});
