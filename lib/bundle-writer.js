const path = require("path");
const fs = require("fs-extra");

async function writeBundle(post, frontmatter, markdown, config) {
  const slug = safeSlug(post.slug || `post-${post.id}`);
  const dir = path.resolve(config.output_base || ".", slug);
  const filePath = path.join(dir, "index.md");
  const content = `${frontmatter}\n\n${markdown}\n`;

  await fs.ensureDir(dir);
  await fs.writeFile(filePath, content, "utf8");

  return {
    slug,
    filePath
  };
}

function safeSlug(value) {
  return decodeSlug(value)
    .toLowerCase()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[\s.-]+|[\s.-]+$/g, "")
    || "post";
}

function decodeSlug(value) {
  const slug = String(value || "");

  try {
    return decodeURIComponent(slug);
  } catch (error) {
    return slug;
  }
}

module.exports = {
  safeSlug,
  writeBundle
};
