const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { CLAUDE_DIR, VERSION_CACHE_FILE, profileDir } = require('./paths');
const {
  ensureSwapDir, validateName, getActiveProfile, getProfiles, ensureManaged,
  getDirSize, getLastUsed, formatDate, formatTokens, getTokenUsage, getAuthInfo, copyDirSync,
  isSharedSessions, enableSharedSessions, disableSharedSessions, linkSharedIfEnabled,
} = require('./utils');

function buildRows(profiles, active) {
  return profiles.map(name => {
    const dir = profileDir(name);
    const size = getDirSize(dir);
    const lastUsed = formatDate(getLastUsed(dir));
    const usage = getTokenUsage(dir);
    const todayStr = usage.todayTokens > 0 ? formatTokens(usage.todayTokens) : '-';
    const totalStr = usage.totalTokens > 0 ? formatTokens(usage.totalTokens) : '-';
    const auth = name === active ? getAuthInfo() : null;
    const account = auth ? `${auth.email || '?'} (${auth.orgName || auth.subscriptionType || '?'})` : '';
    const isActive = name === active;
    return { name, size, lastUsed, todayStr, totalStr, account, isActive };
  });
}

function formatRow(row, cursor, nameW, sizeW, todayW, totalW) {
  const DIM = '\x1b[2m';
  const RESET = '\x1b[0m';
  const BOLD = '\x1b[1m';
  const CYAN = '\x1b[36m';
  const GREEN = '\x1b[32m';

  let prefix;
  if (cursor) {
    prefix = `${CYAN}❯${RESET}`;
  } else {
    prefix = ' ';
  }

  const activeTag = row.isActive ? `${GREEN}*${RESET}` : ' ';
  const nameStr = cursor
    ? `${BOLD}${row.name}${RESET}`
    : row.name;

  let line = `${prefix}${activeTag} ${nameStr.padEnd(nameW + (cursor ? BOLD.length + RESET.length : 0))}  ${row.size.padEnd(sizeW)}  ${row.todayStr.padEnd(todayW)}  ${row.totalStr.padEnd(totalW)}  ${row.lastUsed}`;
  if (row.account) line += `  ${DIM}${row.account}${RESET}`;
  return line;
}

// --- Interactive helpers ---

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const CLEAR_LINE = '\x1b[2K';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';

function rawConfirm(stdin, prompt) {
  return new Promise((resolve) => {
    process.stdout.write(`${prompt} ${DIM}(y/n)${RESET} `);
    process.stdout.write(SHOW_CURSOR);
    function onKey(key) {
      stdin.removeListener('data', onKey);
      process.stdout.write(HIDE_CURSOR);
      if (key === 'y' || key === 'Y') {
        process.stdout.write('yes\n');
        resolve(true);
      } else {
        process.stdout.write('no\n');
        resolve(false);
      }
    }
    stdin.on('data', onKey);
  });
}

function rawInput(stdin, prompt) {
  return new Promise((resolve) => {
    process.stdout.write(`${prompt} `);
    process.stdout.write(SHOW_CURSOR);
    let buf = '';
    function onKey(key) {
      // Ctrl+C
      if (key === '\x03') {
        stdin.removeListener('data', onKey);
        process.stdout.write(HIDE_CURSOR + '\n');
        resolve(null);
        return;
      }
      // Escape
      if (key === '\x1b') {
        stdin.removeListener('data', onKey);
        process.stdout.write(HIDE_CURSOR + '\n');
        resolve(null);
        return;
      }
      // Enter
      if (key === '\r' || key === '\n') {
        stdin.removeListener('data', onKey);
        process.stdout.write(HIDE_CURSOR + '\n');
        resolve(buf.trim() || null);
        return;
      }
      // Backspace
      if (key === '\x7f' || key === '\b') {
        if (buf.length > 0) {
          buf = buf.slice(0, -1);
          process.stdout.write('\b \b');
        }
        return;
      }
      // Printable chars
      if (key >= ' ' && key.length === 1) {
        buf += key;
        process.stdout.write(key);
      }
    }
    stdin.on('data', onKey);
  });
}

// --- List (interactive) ---

async function listProfiles() {
  ensureManaged();
  let profiles = getProfiles();
  let active = getActiveProfile();

  if (profiles.length === 0) {
    console.log('No profiles found. Create one with: ccs add <name>');
    return;
  }

  let rows = buildRows(profiles, active);

  function calcWidths() {
    return {
      nameW: Math.max(7, ...rows.map(r => r.name.length)),
      sizeW: Math.max(4, ...rows.map(r => r.size.length)),
      todayW: Math.max(5, ...rows.map(r => r.todayStr.length)),
      totalW: Math.max(5, ...rows.map(r => r.totalStr.length)),
    };
  }

  let { nameW, sizeW, todayW, totalW } = calcWidths();

  // Non-interactive fallback (piped output)
  if (!process.stdin.isTTY) {
    const header = `   ${'PROFILE'.padEnd(nameW)}  ${'SIZE'.padEnd(sizeW)}  ${'TODAY'.padEnd(todayW)}  ${'TOTAL'.padEnd(totalW)}  LAST USED`;
    const sep = `   ${'─'.repeat(nameW)}  ${'─'.repeat(sizeW)}  ${'─'.repeat(todayW)}  ${'─'.repeat(totalW)}  ${'─'.repeat(12)}`;
    console.log('\n' + header + '\n' + sep);
    for (const row of rows) {
      console.log(formatRow(row, false, nameW, sizeW, todayW, totalW));
    }
    console.log('');
    return;
  }

  // Interactive mode
  let cursor = rows.findIndex(r => r.isActive);
  if (cursor < 0) cursor = 0;
  let statusMsg = '';
  let moveUpCount = rows.length + 3; // header + sep + rows + help (no trailing \n on help)

  function headerLine() {
    return `   ${'PROFILE'.padEnd(nameW)}  ${'SIZE'.padEnd(sizeW)}  ${'TODAY'.padEnd(todayW)}  ${'TOTAL'.padEnd(totalW)}  LAST USED`;
  }
  function sepLine() {
    return `   ${'─'.repeat(nameW)}  ${'─'.repeat(sizeW)}  ${'─'.repeat(todayW)}  ${'─'.repeat(totalW)}  ${'─'.repeat(12)}`;
  }
  function helpLine() {
    const shared = isSharedSessions();
    const shareTag = shared ? `${BOLD}on${RESET}${DIM}` : 'off';
    return `${DIM}  ↑/↓ navigate  Enter switch  a add  d del  s shared:${shareTag}  q quit${RESET}`;
  }

  function render() {
    process.stdout.write(`\x1b[${moveUpCount}A`);
    process.stdout.write(CLEAR_LINE + headerLine() + '\n');
    process.stdout.write(CLEAR_LINE + sepLine() + '\n');
    for (let i = 0; i < rows.length; i++) {
      process.stdout.write(CLEAR_LINE + formatRow(rows[i], i === cursor, nameW, sizeW, todayW, totalW) + '\n');
    }
    process.stdout.write(CLEAR_LINE + helpLine());
    if (statusMsg) {
      process.stdout.write('\n' + CLEAR_LINE + statusMsg);
      statusMsg = '';
    }
  }

  function refreshData() {
    profiles = getProfiles();
    active = getActiveProfile();
    rows = buildRows(profiles, active);
    ({ nameW, sizeW, todayW, totalW } = calcWidths());
    if (cursor >= rows.length) cursor = rows.length - 1;
    if (cursor < 0) cursor = 0;
  }

  // Reserve space and do initial render
  process.stdout.write(HIDE_CURSOR);
  process.stdout.write('\n'.repeat(moveUpCount));
  render();

  return new Promise((resolve) => {
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let busy = false; // prevent input during confirm/input prompts

    function cleanup() {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onKey);
      process.stdout.write(SHOW_CURSOR + '\n\n');
    }

    // Erase the interactive UI completely so status messages print clean
    function clearUI() {
      process.stdout.write(`\x1b[${moveUpCount}A`);
      for (let i = 0; i <= moveUpCount; i++) {
        process.stdout.write(CLEAR_LINE + (i < moveUpCount ? '\n' : ''));
      }
      process.stdout.write(`\x1b[${moveUpCount}A`);
    }

    // Resize the reserved space when rows count changes
    function resizeAndRender() {
      const newMoveUp = rows.length + 3;
      if (newMoveUp !== moveUpCount) {
        // Clear old block, reserve new size
        clearUI();
        moveUpCount = newMoveUp;
        process.stdout.write('\n'.repeat(moveUpCount));
      }
      render();
    }

    async function onKey(key) {
      if (busy) return;

      // Ctrl+C
      if (key === '\x03') {
        cleanup();
        process.exit(0);
      }
      // q - quit
      if (key === 'q') {
        cleanup();
        resolve();
        return;
      }
      // Arrow up / k
      if (key === '\x1b[A' || key === 'k') {
        cursor = (cursor - 1 + rows.length) % rows.length;
        render();
        return;
      }
      // Arrow down / j
      if (key === '\x1b[B' || key === 'j') {
        cursor = (cursor + 1) % rows.length;
        render();
        return;
      }
      // Enter - switch profile
      if (key === '\r' || key === '\n') {
        const selected = rows[cursor].name;
        if (selected === active) {
          statusMsg = `${DIM}Already on "${selected}"${RESET}`;
          render();
          return;
        }
        busy = true;
        clearUI();
        const yes = await rawConfirm(stdin, `${YELLOW}Switch to "${selected}"?${RESET}`);
        if (yes) {
          switchProfile(selected);
          refreshData();
          cursor = rows.findIndex(r => r.isActive);
          if (cursor < 0) cursor = 0;
        }
        // Re-reserve and render
        moveUpCount = rows.length + 3;
        process.stdout.write('\n'.repeat(moveUpCount));
        render();
        busy = false;
        return;
      }
      // d / Delete - delete profile
      if (key === 'd' || key === '\x1b[3~') {
        const selected = rows[cursor].name;
        if (selected === active) {
          statusMsg = `${RED}Cannot delete active profile "${selected}"${RESET}`;
          render();
          return;
        }
        busy = true;
        clearUI();
        const yes = await rawConfirm(stdin, `${RED}Delete profile "${selected}"?${RESET}`);
        if (yes) {
          const dest = profileDir(selected);
          fs.rmSync(dest, { recursive: true, force: true });
          refreshData();
        }
        moveUpCount = rows.length + 3;
        process.stdout.write('\n'.repeat(moveUpCount));
        render();
        busy = false;
        return;
      }
      // a - add profile
      if (key === 'a') {
        busy = true;
        clearUI();
        const name = await rawInput(stdin, `${BOLD}New profile name:${RESET}`);
        if (name) {
          try {
            validateName(name);
            if (fs.existsSync(profileDir(name))) {
              process.stdout.write(`${RED}Profile "${name}" already exists${RESET}\n`);
            } else {
              const dest = profileDir(name);
              fs.mkdirSync(dest, { recursive: true });
              fs.unlinkSync(CLAUDE_DIR);
              fs.symlinkSync(dest, CLAUDE_DIR);
              const now = new Date();
              fs.utimesSync(dest, now, now);
              linkSharedIfEnabled(dest);
              process.stdout.write(`Profile "${name}" created. Run Claude Code and login.\n`);
              refreshData();
              cursor = rows.findIndex(r => r.name === name);
              if (cursor < 0) cursor = 0;
            }
          } catch (err) {
            process.stdout.write(`${RED}${err.message}${RESET}\n`);
          }
        }
        moveUpCount = rows.length + 3;
        process.stdout.write('\n'.repeat(moveUpCount));
        render();
        busy = false;
        return;
      }
      // s - toggle shared sessions
      if (key === 's') {
        busy = true;
        clearUI();
        const shared = isSharedSessions();
        if (shared) {
          const yes = await rawConfirm(stdin, `${YELLOW}Disable shared sessions? Each profile will get its own copy.${RESET}`);
          if (yes) {
            disableSharedSessions();
            process.stdout.write(`${DIM}Shared sessions disabled${RESET}\n`);
          }
        } else {
          const yes = await rawConfirm(stdin, `${YELLOW}Enable shared sessions? All profiles will share session data.${RESET}`);
          if (yes) {
            enableSharedSessions();
            process.stdout.write(`${DIM}Shared sessions enabled${RESET}\n`);
          }
        }
        refreshData();
        moveUpCount = rows.length + 3;
        process.stdout.write('\n'.repeat(moveUpCount));
        render();
        busy = false;
        return;
      }
      // Escape (plain, not arrow sequence)
      if (key === '\x1b') {
        cleanup();
        resolve();
        return;
      }
    }

    stdin.on('data', onKey);
  });
}

function switchProfile(name) {
  const dest = profileDir(name);

  try {
    const stat = fs.lstatSync(CLAUDE_DIR);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(CLAUDE_DIR);
    } else {
      console.error('Error: ~/.claude is a real directory. Run "ccs add <name>" first.');
      return;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  fs.symlinkSync(dest, CLAUDE_DIR);
  const now = new Date();
  fs.utimesSync(dest, now, now);

  console.log(`Switched to profile "${name}"`);

  if (process.platform === 'darwin') {
    console.log('\nNote: If using OAuth on macOS, run /logout then /login in Claude Code.');
  }
}

async function addProfile(name) {
  validateName(name);
  ensureManaged();

  const dest = profileDir(name);
  if (fs.existsSync(dest)) {
    throw new Error(`Profile "${name}" already exists`);
  }

  // Create empty profile directory
  fs.mkdirSync(dest, { recursive: true });

  // Switch to the new profile
  try {
    const stat = fs.lstatSync(CLAUDE_DIR);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(CLAUDE_DIR);
    } else if (stat.isDirectory()) {
      // First time — migrate existing dir to "default" first
      const defaultDir = profileDir('default');
      if (!fs.existsSync(defaultDir)) {
        fs.renameSync(CLAUDE_DIR, defaultDir);
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  fs.symlinkSync(dest, CLAUDE_DIR);
  const now = new Date();
  fs.utimesSync(dest, now, now);
  linkSharedIfEnabled(dest);

  console.log(`Profile "${name}" created and set as active.`);
  console.log('Run Claude Code and login to set up this profile.');
}

async function useProfile(name) {
  validateName(name);
  ensureManaged();

  const dest = profileDir(name);
  if (!fs.existsSync(dest)) {
    const profiles = getProfiles();
    let msg = `Profile "${name}" not found.`;
    if (profiles.length > 0) msg += ` Available: ${profiles.join(', ')}`;
    throw new Error(msg);
  }

  const active = getActiveProfile();
  if (active === name) {
    console.log(`Already on profile "${name}"`);
    return;
  }

  switchProfile(name);
}

async function removeProfile(name) {
  validateName(name);
  ensureManaged();

  const dest = profileDir(name);
  if (!fs.existsSync(dest)) {
    throw new Error(`Profile "${name}" not found`);
  }

  const active = getActiveProfile();
  if (active === name) {
    throw new Error(`Cannot remove the active profile "${name}". Switch to another profile first with: ccs use <other>`);
  }

  fs.rmSync(dest, { recursive: true, force: true });
  console.log(`Profile "${name}" removed`);
}

async function currentProfile() {
  ensureManaged();
  const active = getActiveProfile();
  if (active) {
    console.log(active);
  } else {
    console.log('No active profile. Run "ccs add <name>" to create one.');
  }
}

async function updateClaude() {
  console.log('Checking for Claude Code updates...\n');

  let current;
  try {
    current = execSync('claude --version 2>/dev/null').toString().trim();
    console.log(`Current version: ${current}`);
  } catch {
    throw new Error('Claude Code is not installed.');
  }

  console.log('Updating Claude Code...\n');

  const claudePath = execSync('which claude 2>/dev/null').toString().trim();
  let realPath;
  try {
    realPath = fs.realpathSync(claudePath);
  } catch {
    realPath = claudePath;
  }

  let cmd;
  if (realPath.includes('.local/share/claude/versions') || realPath.includes('.claude/bin')) {
    cmd = 'claude update';
  } else {
    cmd = 'npm install -g @anthropic-ai/claude-code@latest';
  }

  try {
    execSync(cmd, { stdio: 'inherit', timeout: 120000 });

    try {
      const updated = execSync('claude --version 2>/dev/null').toString().trim();
      console.log(`\nClaude Code is now at version: ${updated}`);
    } catch {
      console.log('\nUpdate completed.');
    }

    try { fs.unlinkSync(VERSION_CACHE_FILE); } catch {}
  } catch {
    throw new Error(`Failed to update Claude Code. Try running manually: ${cmd}`);
  }
}

const VERSION_CACHE_TTL = 4 * 60 * 60 * 1000; // 4 hours

function checkOutdated() {
  try {
    let currentVersion;
    try {
      currentVersion = execSync('claude --version 2>/dev/null').toString().trim().split(/\s+/)[0];
    } catch {
      return;
    }

    let latestVersion = null;

    try {
      const cache = JSON.parse(fs.readFileSync(VERSION_CACHE_FILE, 'utf8'));
      if (cache.timestamp && Date.now() - cache.timestamp < VERSION_CACHE_TTL) {
        latestVersion = cache.latest;
      }
    } catch {}

    if (!latestVersion) {
      try {
        latestVersion = execSync('npm view @anthropic-ai/claude-code version 2>/dev/null', { timeout: 10000 })
          .toString().trim();
        ensureSwapDir();
        fs.writeFileSync(VERSION_CACHE_FILE, JSON.stringify({ latest: latestVersion, timestamp: Date.now() }));
      } catch {
        return;
      }
    }

    if (latestVersion && currentVersion !== latestVersion) {
      console.log(`\n\x1b[33m⚠  Claude Code outdated: ${currentVersion} → ${latestVersion}\x1b[0m`);
      console.log(`   Run \x1b[1mccs update\x1b[0m to update.`);
    }
  } catch {}
}

async function shareCommand(arg) {
  ensureManaged();
  const shared = isSharedSessions();

  if (!arg) {
    console.log(`Shared sessions: ${shared ? 'on' : 'off'}`);
    if (shared) {
      console.log('All profiles share the same session data (projects/).');
    } else {
      console.log('Each profile has its own session data.');
    }
    console.log(`\nToggle with: ccs share on  or  ccs share off`);
    return;
  }

  if (arg === 'on') {
    if (shared) {
      console.log('Shared sessions already enabled.');
      return;
    }
    enableSharedSessions();
    console.log('Shared sessions enabled. All profiles now share session data.');
  } else if (arg === 'off') {
    if (!shared) {
      console.log('Shared sessions already disabled.');
      return;
    }
    disableSharedSessions();
    console.log('Shared sessions disabled. Each profile now has its own session data.');
  } else {
    console.error(`Unknown option: ${arg}\nUsage: ccs share [on|off]`);
    process.exit(1);
  }
}

module.exports = { listProfiles, addProfile, useProfile, removeProfile, currentProfile, updateClaude, checkOutdated, shareCommand };
