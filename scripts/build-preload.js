'use strict';

// Sandboxed preload scripts can only require('electron'), so bundle the
// multi-file assistant preload into one file.
const path = require('path');

const ENTRY = path.join(__dirname, '..', 'src', 'windows', 'assistant', 'preload.js');
const OUTFILE = path.join(__dirname, '..', 'src', 'windows', 'assistant', 'preload.bundle.js');

function build() {
  require('esbuild').buildSync({
    entryPoints: [ENTRY],
    outfile: OUTFILE,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'warning'
  });
  return OUTFILE;
}

if (require.main === module) {
  console.log('[build-preload] wrote', build());
}

module.exports = { build, OUTFILE };
