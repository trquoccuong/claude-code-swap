#!/usr/bin/env node

const { listProfiles, addProfile, useProfile, removeProfile, currentProfile, updateClaude, checkOutdated, shareCommand } = require('../lib/commands');

const [,, command, ...args] = process.argv;

const USAGE = `Usage: ccs <command> [options]

Commands:
  ls                List profiles (↑/↓ Enter:switch a:add d:del q:quit)
  add <name>        Save current ~/.claude as a new profile
  use <name>        Switch to a profile
  rm <name>         Remove a profile
  current           Show the currently active profile
  share [on|off]    Toggle shared sessions across profiles
  update            Update Claude Code to the latest version
  help              Show this help message

Examples:
  ccs add personal
  ccs use work
  ccs ls`;

async function main() {
  try {
    switch (command) {
      case 'ls':
      case 'list':
        await listProfiles();
        break;
      case 'add':
        if (!args[0]) {
          console.error('Error: profile name required\nUsage: ccs add <name>');
          process.exit(1);
        }
        await addProfile(args[0]);
        break;
      case 'use':
      case 'switch':
        if (!args[0]) {
          console.error('Error: profile name required\nUsage: ccs use <name>');
          process.exit(1);
        }
        await useProfile(args[0]);
        break;
      case 'rm':
      case 'remove':
        if (!args[0]) {
          console.error('Error: profile name required\nUsage: ccs rm <name>');
          process.exit(1);
        }
        await removeProfile(args[0]);
        break;
      case 'current':
        await currentProfile();
        break;
      case 'share':
        await shareCommand(args[0]);
        break;
      case 'update':
        await updateClaude();
        break;
      case undefined:
        await listProfiles();
        break;
      case 'help':
      case '--help':
      case '-h':
        console.log(USAGE);
        break;
      default:
        console.error(`Unknown command: ${command}\n`);
        console.log(USAGE);
        process.exit(1);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  // Check for outdated Claude Code after every command
  if (command !== 'update') {
    checkOutdated();
  }
}

main();
