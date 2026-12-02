'use strict';

// The maintained checkout intentionally excludes bulky historical source art.
// In this workspace it lives in the parent project; never apply this fallback
// to runtime assets, which must always be read from the maintained checkout.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const workspace = path.dirname(root);

function historicalPath(relative) {
  if (typeof relative !== 'string' || !/^design\//.test(relative) || relative.split(/[\\/]/).includes('..')) {
    throw new Error('Expected a relative design/ historical fixture path');
  }
  const local = path.join(root, relative);
  if (fs.existsSync(local)) return local;
  if (path.basename(root) === 'wechat-current') {
    const archived = path.join(workspace, relative);
    if (fs.existsSync(archived)) return archived;
  }
  throw new Error('Historical fixture is missing: ' + relative + '. Restore the project design archive.');
}

function fixtureOrRuntimePath(relative) {
  if (relative.startsWith('design/')) return historicalPath(relative);
  if (relative === 'scripts/pixel-ui-review.cjs') return historicalScriptPath(relative);
  return path.join(root, relative);
}

function historicalScriptPath(relative) {
  if (!['scripts/build-model-reference.cjs', 'scripts/pixel-ui-review.cjs'].includes(relative)) {
    throw new Error('Script is not an approved historical fixture: ' + relative);
  }
  const local = path.join(root, relative);
  if (fs.existsSync(local)) return local;
  const archived = path.join(workspace, relative);
  if (path.basename(root) === 'wechat-current' && fs.existsSync(archived)) return archived;
  throw new Error('Historical fixture is missing: ' + relative);
}

module.exports = { historicalPath, fixtureOrRuntimePath, historicalScriptPath };
