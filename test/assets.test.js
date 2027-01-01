const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../public');

// Browsers may hold scripts cached before no-cache headers existed. A URL that
// changes with the content keeps a new page from running an old script.
test('asset URLs in index.html match the current file contents', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const assets = [...html.matchAll(/(?:src|href)="\/([\w-]+\.(?:js|css))([^"]*)"/g)];
  assert.equal(assets.length, 4);
  for (const [, file, query] of assets) {
    const version = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex').slice(0, 8);
    assert.equal(query, `?v=${version}`, `${file} changed: use /${file}?v=${version} in public/index.html`);
  }
});
