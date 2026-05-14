require("dotenv").config({ quiet: true });

const http = require("http");
const path = require("path");
const fs = require("fs-extra");
const axios = require("axios");
const { spawn } = require("child_process");
const config = require("./config.json");
const ConversionHistory = require("./lib/conversion-history");

const PORT = Number(process.env.PORT || config.ui_port || 5199);
const API_URL = String(config.wordpress_api_url || "").replace(/\/$/, "");
const HUGO_ROOT = path.resolve(process.env.HUGO_ROOT || config.hugo_root || "../cms");
const WORK_DIR = path.resolve(process.env.WORK_DIR || config.work_dir || ".wp-selection-cache");
const HISTORY_PATH = path.join(__dirname, "conversion-history.json");
const CONTENT_DIRS = {
  articles: path.join(HUGO_ROOT, "content", "articles"),
  news: path.join(HUGO_ROOT, "content", "news")
};

let cache = {
  fetchedAt: null,
  items: []
};

let history = new ConversionHistory(HISTORY_PATH);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/") {
      return sendHtml(res, pageHtml());
    }

    if (req.method === "GET" && url.pathname === "/api/content") {
      const refresh = url.searchParams.get("refresh") === "1";
      if (refresh || cache.items.length === 0) {
        cache = {
          fetchedAt: new Date().toISOString(),
          items: await fetchAllContent()
        };
      }
      return sendJson(res, {
        fetchedAt: cache.fetchedAt,
        items: cache.items,
        history: history.records,
        historyStats: history.getStats()
      });
    }

    if (req.method === "POST" && url.pathname === "/api/convert") {
      const body = await readJson(req);
      const result = await convertSelection(body.selected || []);
      return sendJson(res, result);
    }

    sendJson(res, { error: "Not found" }, 404);
  } catch (error) {
    sendJson(res, { error: error.message }, 500);
  }
});

server.listen(PORT, async () => {
  await history.load();
  console.log(`WordPress shortlist UI: http://localhost:${PORT}`);
  console.log(`Hugo root: ${HUGO_ROOT}`);
  const stats = history.getStats();
  if (stats.total > 0) {
    console.log(`Conversion history: ${stats.total} items (posts=${stats.byType.post || 0}, pages=${stats.byType.page || 0})`);
  }
});

async function fetchAllContent() {
  if (!API_URL) throw new Error("wordpress_api_url is required in config.json");

  const [posts, pages] = await Promise.all([
    fetchCollection("posts"),
    fetchCollection("pages")
  ]);

  return [...posts, ...pages]
    .map(toSummary)
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}

async function fetchCollection(collection) {
  const items = [];
  let page = 1;

  while (true) {
    const response = await axios.get(`${API_URL}/${collection}`, {
      timeout: Number(config.wordpress_fetch_timeout || 30000),
      params: {
        per_page: 100,
        page,
        context: "view"
      },
      headers: process.env.WORDPRESS_API_KEY
        ? { Authorization: `Bearer ${process.env.WORDPRESS_API_KEY}` }
        : undefined
    });

    items.push(...response.data);
    const totalPages = Number(response.headers["x-wp-totalpages"] || page);
    if (page >= totalPages || response.data.length === 0) break;
    page += 1;
  }

  return items;
}

function toSummary(item) {
  const title = stripHtml(item.title && item.title.rendered) || item.slug || `${item.type}-${item.id}`;
  const excerpt = stripHtml(item.excerpt && item.excerpt.rendered);
  return {
    id: item.id,
    type: item.type || "post",
    slug: item.slug,
    title,
    excerpt,
    date: item.date,
    link: item.link,
    status: item.status,
    source: item
  };
}

async function convertSelection(selected) {
  if (!Array.isArray(selected) || selected.length === 0) {
    throw new Error("Select at least one item.");
  }

  const byId = new Map(cache.items.map((item) => [`${item.type}:${item.id}`, item.source]));
  const groups = { articles: [], news: [] };

  for (const selection of selected) {
    const category = selection.category === "news" ? "news" : "articles";
    const source = byId.get(`${selection.type}:${selection.id}`);
    if (!source) throw new Error(`Item not found in cache: ${selection.type}:${selection.id}`);
    groups[category].push(source);
  }

  await fs.ensureDir(WORK_DIR);
  const results = [];

  for (const [category, items] of Object.entries(groups)) {
    if (items.length === 0) continue;

    const inputPath = path.join(WORK_DIR, `${category}.json`);
    await fs.writeJson(inputPath, items, { spaces: 2 });
    await fs.ensureDir(CONTENT_DIRS[category]);

    await runConverter(inputPath, CONTENT_DIRS[category]);
    results.push({
      category,
      count: items.length,
      output: CONTENT_DIRS[category]
    });
  }

  // Reload history to include newly converted items
  history = new (require("./lib/conversion-history"))(HISTORY_PATH);
  await history.load();

  return { ok: true, results };
}

function runConverter(inputPath, outputDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "converter.js"), inputPath, outputDir], {
      cwd: __dirname,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    child.stdout.on("data", (data) => { output += data.toString(); });
    child.stderr.on("data", (data) => { output += data.toString(); });
    child.on("close", (code) => {
      if (code === 0) return resolve(output);
      reject(new Error(output || `converter exited with code ${code}`));
    });
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function sendHtml(res, html) {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

function pageHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>WordPress Shortlist</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #f7f7f8; color: #1f2937; }
    header { padding: 18px 24px; background: #fff; border-bottom: 1px solid #ddd; display: flex; gap: 12px; align-items: center; justify-content: space-between; }
    main { padding: 18px 24px; }
    button, select, input { font: inherit; }
    button { border: 1px solid #1f2937; background: #1f2937; color: white; border-radius: 6px; padding: 8px 12px; cursor: pointer; }
    button.secondary { background: white; color: #1f2937; }
    button:disabled { opacity: .55; cursor: wait; }
    .toolbar { display: flex; gap: 10px; align-items: center; margin-bottom: 14px; flex-wrap: wrap; }
    .toolbar input { padding: 8px 10px; border: 1px solid #ccc; border-radius: 6px; min-width: 260px; }
    table { width: 100%; border-collapse: collapse; background: white; border: 1px solid #ddd; }
    th, td { padding: 10px; border-bottom: 1px solid #eee; text-align: left; vertical-align: top; }
    th { font-size: 12px; text-transform: uppercase; color: #6b7280; background: #fafafa; }
    tr.selected { background: #f0f7ff; }
    tr.converted { background: #f0fdf4; opacity: 0.7; color: #9ca3af; }
    tr.converted input[type="checkbox"] { opacity: 0.5; cursor: not-allowed; }
    tr.converted select { opacity: 0.5; cursor: not-allowed; }
    input[type="checkbox"]:disabled { cursor: not-allowed; }
    select:disabled { cursor: not-allowed; }
    .title { font-weight: 650; }
    .meta { color: #6b7280; font-size: 12px; margin-top: 3px; }
    .converted-badge { display: inline-block; background: #22c55e; color: white; font-size: 10px; padding: 2px 6px; border-radius: 3px; margin-left: 6px; font-weight: 600; }
    .excerpt { color: #4b5563; font-size: 13px; max-width: 680px; }
    .status { margin-left: auto; color: #4b5563; font-size: 13px; }
    select { padding: 6px; border-radius: 6px; border: 1px solid #ccc; }
  </style>
</head>
<body>
  <header>
    <strong>WordPress Shortlist</strong>
    <div style="flex: 1; display: flex; gap: 20px; align-items: center; font-size: 12px;">
      <span id="conversionStats" style="color: #6b7280;"></span>
      <span id="status" class="status">Loading...</span>
    </div>
  </header>
  <main>
    <div class="toolbar">
      <button id="refresh">Refresh WordPress</button>
      <button id="convert">Create Hugo Posts</button>
      <input id="search" placeholder="Search title, slug, excerpt">
      <span id="count" class="status"></span>
    </div>
    <table>
      <thead>
        <tr>
          <th>Select</th>
          <th>Content</th>
          <th>Type</th>
          <th>Hugo Section</th>
          <th>WordPress URL</th>
        </tr>
      </thead>
      <tbody id="rows"></tbody>
    </table>
  </main>
  <script>
    let items = [];
    let history = [];
    let historyStats = {};
    const selected = new Map();
    const rows = document.getElementById('rows');
    const statusEl = document.getElementById('status');
    const countEl = document.getElementById('count');
    const searchEl = document.getElementById('search');
    const statsEl = document.getElementById('conversionStats');

    async function load(refresh = false) {
      statusEl.textContent = 'Fetching WordPress content...';
      const res = await fetch('/api/content' + (refresh ? '?refresh=1' : ''));
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to fetch content');
      items = data.items || [];
      history = data.history || [];
      historyStats = data.historyStats || {};
      statusEl.textContent = 'Fetched ' + items.length + ' items';
      updateStats();
      render();
    }

    function updateStats() {
      if (historyStats.total) {
        statsEl.textContent = 'History: ' + historyStats.total + ' converted (posts=' + (historyStats.byType.post || 0) + ', pages=' + (historyStats.byType.page || 0) + ')';
      } else {
        statsEl.textContent = '';
      }
    }

    function isConverted(item) {
      return history.some(record => record.id === item.id && record.type === item.type);
    }

    function getConvertedDate(item) {
      const record = history.find(r => r.id === item.id && r.type === item.type);
      return record ? new Date(record.convertedAt).toLocaleDateString() : '';
    }

    function render() {
      const q = searchEl.value.toLowerCase();
      const filtered = items.filter(item => !q ||
        [item.title, item.slug, item.excerpt, item.type].join(' ').toLowerCase().includes(q));
      
      // Remove converted items from selection
      for (const [key] of selected.entries()) {
        const [type, id] = key.split(':');
        const item = items.find(i => i.type === type && i.id === Number(id));
        if (item && isConverted(item)) {
          selected.delete(key);
        }
      }
      
      countEl.textContent = selected.size + ' selected / ' + filtered.length + ' shown';
      rows.innerHTML = filtered.map(item => {
        const key = item.type + ':' + item.id;
        const current = selected.get(key) || { category: item.type === 'page' ? 'articles' : 'news' };
        const converted = isConverted(item);
        const convertedDate = getConvertedDate(item);
        const classes = [selected.has(key) ? 'selected' : '', converted ? 'converted' : ''].filter(Boolean).join(' ');
        return '<tr class="' + classes + '">' +
          '<td><input type="checkbox" data-key="' + key + '" ' + (selected.has(key) ? 'checked' : '') + (converted ? ' disabled title="Already converted"' : '') + '></td>' +
          '<td><div class="title">' + escapeHtml(item.title) + (converted ? '<span class="converted-badge">Converted ' + convertedDate + '</span>' : '') + '</div>' +
          '<div class="meta">' + escapeHtml(item.slug || '') + ' · ' + escapeHtml(item.date || '') + '</div>' +
          '<div class="excerpt">' + escapeHtml(item.excerpt || '') + '</div></td>' +
          '<td>' + escapeHtml(item.type) + '</td>' +
          '<td><select data-category="' + key + '" ' + (converted ? 'disabled title="Already converted"' : '') + '>' +
          '<option value="articles" ' + (current.category === 'articles' ? 'selected' : '') + '>articles</option>' +
          '<option value="news" ' + (current.category === 'news' ? 'selected' : '') + '>news</option>' +
          '</select></td>' +
          '<td>' + (item.link ? '<a href="' + escapeHtml(item.link) + '" target="_blank" style="color: #0066cc; text-decoration: none;">View Post →</a>' : 'N/A') + '</td>' +
        '</tr>';
      }).join('');
    }

    rows.addEventListener('change', (event) => {
      if (event.target.disabled) return;
      const key = event.target.dataset.key || event.target.dataset.category;
      if (!key) return;
      
      // Find the item to check if it's converted
      const [type, id] = key.split(':');
      const item = items.find(i => i.type === type && i.id === Number(id));
      
      // Prevent selecting converted items
      if (item && isConverted(item)) {
        event.target.checked = false;
        selected.delete(key);
        render();
        return;
      }
      
      if (event.target.type === 'checkbox') {
        if (event.target.checked) {
          const categorySelect = rows.querySelector('select[data-category="' + key + '"]');
          selected.set(key, selected.get(key) || { category: categorySelect ? categorySelect.value : 'news' });
        }
        else selected.delete(key);
      } else {
        selected.set(key, { category: event.target.value });
      }
      render();
    });

    document.getElementById('refresh').onclick = () => load(true).catch(showError);
    searchEl.oninput = render;
    document.getElementById('convert').onclick = async () => {
      const button = document.getElementById('convert');
      button.disabled = true;
      statusEl.textContent = 'Creating Hugo posts...';
      try {
        const payload = [...selected.entries()].map(([key, value]) => {
          const [type, id] = key.split(':');
          return { type, id: Number(id), category: value.category };
        });
        const res = await fetch('/api/convert', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ selected: payload })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Conversion failed');
        statusEl.textContent = 'Created ' + data.results.map(r => r.count + ' ' + r.category).join(', ');
      } catch (error) {
        showError(error);
      } finally {
        button.disabled = false;
      }
    };

    function showError(error) {
      statusEl.textContent = error.message;
    }

    function escapeHtml(value) {
      return String(value || '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[ch]));
    }

    load().catch(showError);
  </script>
</body>
</html>`;
}
