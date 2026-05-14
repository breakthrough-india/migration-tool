# WordPress to Hugo Markdown Converter

Converts WordPress REST API JSON exports for posts or pages into Hugo page bundles:

```text
output/
  post-slug/
    index.md
```

## Setup

```bash
npm.cmd install
```

PowerShell may block `npm` directly on this machine, so `npm.cmd` is the safer command.

## Usage

### Shortlist UI

Run the local UI to fetch WordPress posts/pages, shortlist content, choose the Hugo section
(`articles` or `news`), upload images through the media worker, and write Hugo bundles:

```bash
npm.cmd run ui
```

Open:

```text
http://localhost:5199
```

For media uploads through the admin media worker, copy `.env.example` to `.env` and set:

```text
MEDIA_WORKER_URL=https://your-media-worker.example.com
MEDIA_WORKER_TOKEN=your_github_admin_token
HUGO_ROOT=../cms
```

`MEDIA_WORKER_TOKEN` must belong to a GitHub account with admin access in the backend.

### Batch Conversion

```bash
npm.cmd run convert
```

The batch converter requires an input JSON file and output directory:

```bash
node converter.js ./10posts.json ./output
node converter.js ./sucipages.json ./output-pages
```

## Configuration

Edit `config.json` to change:

- `wordpress_api_url`: WordPress media API base URL
- `hugo_root`: Hugo site root used by the shortlist UI
- `image_upload_mode`: `media-worker`, `r2`, or `none`
- `timezone_offset`: timezone appended to local WordPress dates
- `fallback_author`: author used when Yoast metadata is missing

If the WordPress API requires auth, copy `.env.example` to `.env` and set:

```text
WORDPRESS_API_KEY=your_token_here
```

To upload images directly to Cloudflare R2 instead of through the media worker, set
`IMAGE_UPLOAD_MODE=r2` and provide:

```text
R2_ACCOUNT_ID=your_cloudflare_account_id
R2_ACCESS_KEY_ID=your_r2_access_key_id
R2_SECRET_ACCESS_KEY=your_r2_secret_access_key
R2_BUCKET_NAME=your_bucket_name
R2_PUBLIC_BASE_URL=https://your-public-r2-domain.example.com
R2_KEY_PREFIX=wordpress
```

`R2_PUBLIC_BASE_URL` should be the public bucket URL or custom domain used to serve objects from the bucket. If any R2 value is missing, image upload is skipped and the original WordPress image URLs are kept.

## Output

Each `index.md` contains YAML frontmatter and Markdown body content. Posts and pages use the same Markdown output format. The converter removes inline styles and WordPress classes, uploads image assets to Cloudflare R2 when configured, rewrites image URLs to the R2 public URL, preserves links/headings/lists, and keeps iframes for embedded video content.

After each run, a summary is written to:

```text
output/conversion-report.txt
```
