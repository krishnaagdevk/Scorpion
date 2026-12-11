'use strict';

// Decides at BUILD time whether the app ships with the daily-unlock lock.
//   internal (default): lock off, app behaves as always.
//   public:             lock on; needs the server URL and public key.
// Returns a function that restores the original config.json.

const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'src', 'services', 'license', 'config.json');

function applyLicenseConfig(mode = 'internal', env = process.env) {
  const original = fs.readFileSync(CONFIG_PATH, 'utf8');
  const config = JSON.parse(original);

  if (mode === 'public') {
    const serverUrl = env.SCORPION_LICENSE_SERVER_URL;
    const publicKey = env.SCORPION_LICENSE_PUBLIC_KEY;
    if (!serverUrl || !publicKey) {
      throw new Error('Public build needs SCORPION_LICENSE_SERVER_URL and SCORPION_LICENSE_PUBLIC_KEY.');
    }
    Object.assign(config, { enforced: true, serverUrl, publicKey });
  } else if (mode === 'internal') {
    Object.assign(config, { enforced: false });
  } else {
    throw new Error(`Unknown license mode "${mode}" (use public or internal).`);
  }

  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`[license] building "${mode}" (lock ${config.enforced ? 'ON' : 'OFF'})`);
  return () => fs.writeFileSync(CONFIG_PATH, original);
}

module.exports = { applyLicenseConfig, CONFIG_PATH };
