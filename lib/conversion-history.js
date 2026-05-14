const fs = require("fs-extra");
const path = require("path");

class ConversionHistory {
  constructor(historyPath = "conversion-history.json") {
    this.historyPath = path.resolve(historyPath);
    this.records = [];
  }

  async load() {
    try {
      if (await fs.pathExists(this.historyPath)) {
        const raw = await fs.readFile(this.historyPath, "utf8");
        this.records = JSON.parse(raw);
        if (!Array.isArray(this.records)) {
          this.records = [];
        }
      }
    } catch (error) {
      this.records = [];
    }
    return this;
  }

  isConverted(postId, postType = "post") {
    return this.records.some(
      (record) => record.id === postId && record.type === postType
    );
  }

  getRecord(postId, postType = "post") {
    return this.records.find(
      (record) => record.id === postId && record.type === postType
    );
  }

  addRecord(postId, postType, slug, hugoSection, outputPath) {
    const existing = this.getRecord(postId, postType);
    if (existing) {
      existing.convertedAt = new Date().toISOString();
      existing.slug = slug;
      existing.hugoSection = hugoSection;
      existing.outputPath = outputPath;
    } else {
      this.records.push({
        id: postId,
        type: postType,
        slug,
        hugoSection,
        outputPath,
        convertedAt: new Date().toISOString()
      });
    }
  }

  async save() {
    await fs.ensureDir(path.dirname(this.historyPath));
    await fs.writeFile(
      this.historyPath,
      JSON.stringify(this.records, null, 2),
      "utf8"
    );
  }

  getStats() {
    const stats = {
      total: this.records.length,
      byType: {},
      bySection: {}
    };

    for (const record of this.records) {
      stats.byType[record.type] = (stats.byType[record.type] || 0) + 1;
      stats.bySection[record.hugoSection] = (stats.bySection[record.hugoSection] || 0) + 1;
    }

    return stats;
  }
}

module.exports = ConversionHistory;
