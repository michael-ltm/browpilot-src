import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOlderVersion, migrateLegacyConfigDir, readPackageVersion } from '../src/node.js';

describe('migrateLegacyConfigDir', () => {
  it('moves ~/.claude-browser to ~/.browpilot when only the legacy dir exists', () => {
    const home = mkdtempSync(join(tmpdir(), 'bp-home-'));
    mkdirSync(join(home, '.claude-browser'));
    writeFileSync(join(home, '.claude-browser', 'config.json'), '{"token":"t"}');
    expect(migrateLegacyConfigDir(home)).toBe(true);
    expect(readFileSync(join(home, '.browpilot', 'config.json'), 'utf8')).toBe('{"token":"t"}');
    expect(existsSync(join(home, '.claude-browser'))).toBe(false);
  });

  it('merges legacy entries into an existing ~/.browpilot without overwriting', () => {
    const home = mkdtempSync(join(tmpdir(), 'bp-home-'));
    mkdirSync(join(home, '.claude-browser', 'developer-profiles'), { recursive: true });
    writeFileSync(join(home, '.claude-browser', 'config.json'), '{"token":"old"}');
    writeFileSync(join(home, '.claude-browser', 'browser-profiles.json'), '{"legacy":true}');
    mkdirSync(join(home, '.browpilot', 'developer-profiles'), { recursive: true });
    writeFileSync(join(home, '.browpilot', 'browser-profiles.json'), '{"new":true}');
    expect(migrateLegacyConfigDir(home)).toBe(true);
    expect(readFileSync(join(home, '.browpilot', 'config.json'), 'utf8')).toBe('{"token":"old"}');
    expect(readFileSync(join(home, '.browpilot', 'browser-profiles.json'), 'utf8')).toBe('{"new":true}');
    expect(existsSync(join(home, '.claude-browser', 'browser-profiles.json'))).toBe(true);
  });

  it('removes the legacy dir once everything has moved', () => {
    const home = mkdtempSync(join(tmpdir(), 'bp-home-'));
    mkdirSync(join(home, '.claude-browser'));
    writeFileSync(join(home, '.claude-browser', 'config.json'), '{}');
    mkdirSync(join(home, '.browpilot'));
    expect(migrateLegacyConfigDir(home)).toBe(true);
    expect(existsSync(join(home, '.claude-browser'))).toBe(false);
  });

  it('is a no-op on a fresh machine', () => {
    const home = mkdtempSync(join(tmpdir(), 'bp-home-'));
    expect(migrateLegacyConfigDir(home)).toBe(false);
    expect(existsSync(join(home, '.browpilot'))).toBe(false);
  });
});

describe('versions', () => {
  it('orders x.y.z numerically, not as text', () => {
    expect(isOlderVersion('0.2.9', '0.2.10')).toBe(true);
    expect(isOlderVersion('0.2.10', '0.2.9')).toBe(false);
    expect(isOlderVersion('0.2.4', '0.2.4')).toBe(false);
    expect(isOlderVersion('0.9.9', '1.0.0')).toBe(true);
  });
  it('reads the package.json one level up and falls back to 0.0.0', () => {
    const root = mkdtempSync(join(tmpdir(), 'bp-version-'));
    expect(readPackageVersion(join(root, 'dist'))).toBe('0.0.0');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
    expect(readPackageVersion(join(root, 'dist'))).toBe('1.2.3');
    rmSync(root, { recursive: true });
  });
});
