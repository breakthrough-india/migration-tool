const KANNADA_PATTERN = /[\u0C80-\u0CFF]/;

function detectLanguage(post) {
  const text = [
    post.title && post.title.rendered,
    post.excerpt && post.excerpt.rendered,
    post.content && post.content.rendered
  ].filter(Boolean).join("\n");

  if (KANNADA_PATTERN.test(text)) {
    return "kn";
  }

  return null;
}

function getLanguageFormatting(language, config) {
  if (language !== "kn") {
    return null;
  }

  return {
    extraFont: config.kannada_extra_font,
    styleBlock: `<style>
.post-content, .post-title, .post-description, .post-toc {
  font-family: '${config.kannada_font_family}', system-ui, sans-serif;
}
</style>`
  };
}

module.exports = {
  detectLanguage,
  getLanguageFormatting
};
