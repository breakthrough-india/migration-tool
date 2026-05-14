const YAML = require("yaml");
const { decodeText, buildDescription } = require("./markdown-builder");

function buildFrontmatter(post, imageUrl, config, options = {}) {
  const title = getTitle(post);
  const author = getAuthor(post, config);

  const data = {
    title,
    date: formatDate(post.date, config.timezone_offset),
    lastmod: formatDate(post.modified || post.date, config.timezone_offset),
    draft: false,
    description: buildDescription(
      post.excerpt && post.excerpt.rendered,
      post.content && post.content.rendered
    ),
    author,
    tags: [],
    toc: true,
    comments: options.language === "kn" ? false : true
  };

  if (imageUrl) {
    data.image = imageUrl;
  }

  if (options.languageFormatting && options.languageFormatting.extraFont) {
    data.extra_font = options.languageFormatting.extraFont;
  }

  const yaml = YAML.stringify(data, {
    lineWidth: 0,
    defaultKeyType: "PLAIN",
    defaultStringType: "QUOTE_DOUBLE"
  }).trim();

  YAML.parse(yaml);
  return `---\n${yaml}\n---`;
}

function getTitle(post) {
  const renderedTitle = post.title && post.title.rendered;
  const yoastTitle = post.yoast_head_json && post.yoast_head_json.title;
  const slugTitle = post.slug ? String(post.slug).replace(/-/g, " ") : `Post ${post.id || ""}`.trim();

  return decodeText(renderedTitle || yoastTitle || slugTitle);
}

function getAuthor(post, config) {
  return decodeText(
    post.yoast_head_json && post.yoast_head_json.author
      ? post.yoast_head_json.author
      : config.fallback_author
  );
}

function formatDate(value, timezoneOffset = "+05:30") {
  if (!value) {
    return "";
  }

  const raw = String(value);
  if (/[zZ]|[+-]\d{2}:\d{2}$/.test(raw)) {
    return raw;
  }

  return `${raw}${timezoneOffset}`;
}

module.exports = {
  buildFrontmatter,
  formatDate,
  getAuthor,
  getTitle
};
