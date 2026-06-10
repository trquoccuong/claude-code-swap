const path = require('path');
const os = require('os');

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const SWAP_DIR = path.join(HOME, '.claude-code-swap');
const PROFILES_DIR = path.join(SWAP_DIR, 'profiles');
const VERSION_CACHE_FILE = path.join(SWAP_DIR, 'version-cache.json');
const SHARED_DIR = path.join(SWAP_DIR, 'shared');
const SHARED_PROJECTS_DIR = path.join(SHARED_DIR, 'projects');
const CONFIG_FILE = path.join(SWAP_DIR, 'config.json');

function profileDir(name) {
  return path.join(PROFILES_DIR, name);
}

module.exports = { HOME, CLAUDE_DIR, SWAP_DIR, PROFILES_DIR, VERSION_CACHE_FILE, SHARED_DIR, SHARED_PROJECTS_DIR, CONFIG_FILE, profileDir };
