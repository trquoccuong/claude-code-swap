const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { CLAUDE_DIR, PROFILES_DIR, SHARED_PROJECTS_DIR, CONFIG_FILE, profileDir } = require('./paths');

function ensureSwapDir() {
  fs.mkdirSync(PROFILES_DIR, { recursive: true });
}

function validateName(name) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new Error('Profile name must contain only letters, numbers, hyphens, and underscores');
  }
}

function getActiveProfile() {
  try {
    const stat = fs.lstatSync(CLAUDE_DIR);
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(CLAUDE_DIR);
      const resolved = path.resolve(path.dirname(CLAUDE_DIR), target);
      if (resolved.startsWith(PROFILES_DIR + path.sep)) {
        return path.basename(resolved);
      }
    }
  } catch {
    // ~/.claude doesn't exist
  }
  return null;
}

function getProfiles() {
  ensureSwapDir();
  try {
    return fs.readdirSync(PROFILES_DIR).filter(name => {
      return fs.statSync(profileDir(name)).isDirectory();
    });
  } catch {
    return [];
  }
}

function ensureManaged() {
  ensureSwapDir();
  try {
    const stat = fs.lstatSync(CLAUDE_DIR);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      const defaultDir = profileDir('default');
      if (fs.existsSync(defaultDir)) {
        throw new Error('~/.claude is a real directory and "default" profile already exists. Please resolve manually.');
      }
      console.log('Migrating existing ~/.claude to "default" profile...');
      fs.renameSync(CLAUDE_DIR, defaultDir);
      fs.symlinkSync(defaultDir, CLAUDE_DIR);
      console.log('Done. Your existing config is now the "default" profile.\n');
    }
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
}

function getDirSize(dirPath) {
  try {
    const output = execSync(`du -sh "${dirPath}" 2>/dev/null`).toString().trim();
    return output.split(/\s+/)[0];
  } catch {
    return '?';
  }
}

function getLastUsed(dirPath) {
  try {
    return fs.statSync(dirPath).mtime;
  } catch {
    return null;
  }
}

function formatDate(date) {
  if (!date) return 'unknown';
  const diff = Date.now() - date;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString();
}

function formatTokens(n) {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return String(n);
}

function getTokenUsage(profilePath) {
  try {
    const statsFile = path.join(profilePath, 'stats-cache.json');
    const data = JSON.parse(fs.readFileSync(statsFile, 'utf8'));
    const today = new Date().toISOString().slice(0, 10);
    let todayTokens = 0;
    let totalTokens = 0;
    if (data.dailyModelTokens) {
      for (const entry of data.dailyModelTokens) {
        const dayTotal = Object.values(entry.tokensByModel || {}).reduce((s, v) => s + v, 0);
        totalTokens += dayTotal;
        if (entry.date === today) todayTokens = dayTotal;
      }
    }
    return { todayTokens, totalTokens };
  } catch {
    return { todayTokens: 0, totalTokens: 0 };
  }
}

function getAuthInfo() {
  try {
    const result = execSync('claude auth status --json 2>/dev/null', { timeout: 5000 }).toString().trim();
    return JSON.parse(result);
  } catch {
    return null;
  }
}

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(srcPath), destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// --- Shared sessions config ---

function getConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveConfig(config) {
  ensureSwapDir();
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');
}

function isSharedSessions() {
  return getConfig().sharedSessions === true;
}

function enableSharedSessions() {
  fs.mkdirSync(SHARED_PROJECTS_DIR, { recursive: true });

  const profiles = getProfiles();
  for (const name of profiles) {
    const projDir = path.join(profileDir(name), 'projects');

    try {
      const stat = fs.lstatSync(projDir);
      if (stat.isSymbolicLink()) continue; // already linked
      if (stat.isDirectory()) {
        // Merge into shared
        mergeDirSync(projDir, SHARED_PROJECTS_DIR);
        fs.rmSync(projDir, { recursive: true, force: true });
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }

    fs.symlinkSync(SHARED_PROJECTS_DIR, projDir);
  }

  const config = getConfig();
  config.sharedSessions = true;
  saveConfig(config);
}

function disableSharedSessions() {
  const profiles = getProfiles();
  for (const name of profiles) {
    const projDir = path.join(profileDir(name), 'projects');

    try {
      const stat = fs.lstatSync(projDir);
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(projDir);
        // Copy shared data back to each profile
        copyDirSync(SHARED_PROJECTS_DIR, projDir);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  const config = getConfig();
  config.sharedSessions = false;
  saveConfig(config);
}

function mergeDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      mergeDirSync(srcPath, destPath);
    } else if (!fs.existsSync(destPath)) {
      if (entry.isSymbolicLink()) {
        fs.symlinkSync(fs.readlinkSync(srcPath), destPath);
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }
}

// When adding a new profile with shared sessions on, link its projects/ dir
function linkSharedIfEnabled(profDir) {
  if (!isSharedSessions()) return;
  const projDir = path.join(profDir, 'projects');
  try {
    const stat = fs.lstatSync(projDir);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      mergeDirSync(projDir, SHARED_PROJECTS_DIR);
      fs.rmSync(projDir, { recursive: true, force: true });
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  fs.symlinkSync(SHARED_PROJECTS_DIR, projDir);
}

module.exports = {
  ensureSwapDir, validateName, getActiveProfile, getProfiles, ensureManaged,
  getDirSize, getLastUsed, formatDate, formatTokens, getTokenUsage, getAuthInfo, copyDirSync,
  isSharedSessions, enableSharedSessions, disableSharedSessions, linkSharedIfEnabled,
};
