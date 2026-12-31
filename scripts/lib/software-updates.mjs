import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { androidDownloadUrl, verifyAndroidDownload } from '../android-download.mjs';

const releases = 'https://github.com/Lacr1me/springhues-releases/releases/';
const androidManifest = 'updates/simple-download-android/latest.json';
const windowsManifest = 'updates/simple-download-windows/latest.json';

const androidFields = ['schemaVersion','appId','channel','version','versionCode','downloadUrl','releasePageUrl','size','sha256','publishedAtUtc','notes'];

export function validateAndroidUpdate(value, works) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), 'manifest must be an object');
  assert.deepEqual(Object.keys(value).sort(), [...androidFields].sort(), 'Android manifest schema fields');
  assert.equal(value.schemaVersion, 1);
  assert.equal(value.appId, 'simple-download-android');
  assert.equal(value.channel, 'stable');
  assert.match(value.version, /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.([0-9]{2}|0|[1-9][0-9]{0,5})$/);
  assert.ok(Number.isSafeInteger(value.versionCode) && value.versionCode > 0 && value.versionCode <= 2147483647, 'Android versionCode');
  assert.ok(Number.isSafeInteger(value.size) && value.size >= 2 && value.size <= 268435456, 'APK size must match the client 256 MiB limit');
  assert.match(value.sha256, /^[a-f0-9]{64}$/);
  assert.ok(typeof value.notes === 'string' && value.notes.length <= 8000, 'bounded release notes');
  assert.match(value.publishedAtUtc, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/);
  const published = Date.parse(value.publishedAtUtc);
  assert.ok(Number.isFinite(published) && published >= Date.parse('2020-01-01T00:00:00Z') && published <= Date.now() + 300000, 'release must already be published');
  assert.equal(new Date(published).toISOString().slice(0, 19), value.publishedAtUtc.slice(0, 19), 'valid calendar date');
  const tag = `simple-download-android-v${value.version}`;
  assert.equal(value.downloadUrl, `${releases}download/${tag}/SimpleDownload-${value.version}-Android.apk`, 'exact public APK asset URL');
  assert.equal(value.releasePageUrl, `${releases}tag/${tag}`, 'matching immutable release page');
  const work = works.works.find(item => item.slug === 'simple-download-android');
  assert.ok(work, 'Android work entry required');
  assert.equal(work.version, value.version, 'website and updater versions must agree');
  assert.ok(work.links.some(link => link.kind === 'download' && [value.downloadUrl, androidDownloadUrl(value.version)].includes(link.href)), 'website APK must use the matching release or verified official copy');
  assert.ok(work.links.some(link => link.href === value.releasePageUrl), 'website and updater release page must agree');
  return value;
}

export async function verifyAndroidUpdates(root, { sourceRoot } = {}) {
  const text = await readFile(path.join(root, androidManifest), 'utf8');
  assert.ok(Buffer.byteLength(text) <= 65536, 'bounded Android update manifest');
  const works = JSON.parse(await readFile(path.join(root, 'site/works.json'), 'utf8'));
  const result = validateAndroidUpdate(JSON.parse(text), works);
  if (sourceRoot) {
    assert.equal(text, await readFile(path.join(sourceRoot, androidManifest), 'utf8'), 'built Android manifest differs from source');
    const work = works.works.find(item => item.slug === 'simple-download-android');
    if (work.links.some(link => link.kind === 'download' && link.href === androidDownloadUrl(result.version))) {
      await verifyAndroidDownload(root, result);
    }
  }
  return { published: true, version: result.version, versionCode: result.versionCode, size: result.size };
}

const windowsFields = ['schemaVersion','appId','channel','platform','architecture','version','releaseId','releaseCreatedAtUtc','publishedAtUtc','notes','installerUrl','fileName','size','sha256','releasePageUrl'];

export function validateSoftwareUpdate(value, works) {
  assert.deepEqual(Object.keys(value).sort(), [...windowsFields].sort(), 'manifest schema fields');
  assert.equal(value.schemaVersion, 1);
  for (const [key, expected] of Object.entries({ appId:'simple-download-windows',channel:'stable',platform:'windows',architecture:'x64',fileName:'简单下载.exe' })) assert.equal(value[key], expected, key);
  assert.match(value.version, /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/);
  assert.match(value.releaseId, /^[A-Za-z0-9][A-Za-z0-9._-]{7,95}$/);
  for (const key of ['releaseCreatedAtUtc','publishedAtUtc']) { assert.match(value[key], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/); assert.ok(Number.isFinite(Date.parse(value[key]))); }
  assert.ok(Date.parse(value.releaseCreatedAtUtc) >= Date.parse('2020-01-01T00:00:00Z'));
  assert.ok(Date.parse(value.publishedAtUtc) >= Date.parse(value.releaseCreatedAtUtc));
  assert.ok(Date.parse(value.publishedAtUtc) <= Date.now() + 300000);
  assert.ok(typeof value.notes === 'string' && value.notes.length <= 8000);
  assert.ok(Number.isSafeInteger(value.size) && value.size >= 2 && value.size <= 2147483648);
  assert.match(value.sha256, /^[a-f0-9]{64}$/);
  const tag = `simple-download-windows-v${value.version}-${value.releaseId}`;
  const installer = new URL(value.installerUrl);
  assert.equal(installer.protocol, 'https:'); assert.equal(installer.username, ''); assert.equal(installer.password, ''); assert.equal(installer.port, ''); assert.equal(installer.search, ''); assert.equal(installer.hash, '');
  assert.equal(value.installerUrl, `${releases}download/${tag}/SimpleDownload-${value.version}-Windows-Setup.exe`, 'legacy client requires the exact ASCII compatibility asset');
  assert.equal(value.releasePageUrl, `${releases}tag/${tag}`);
  const work = works.works.find(item => item.slug === 'simple-download-windows');
  assert.ok(work, 'Windows work entry required'); assert.equal(work.version, value.version);
  if (work.releaseAssets !== undefined) {
    const assets = work.releaseAssets;
    assert.deepEqual(Object.keys(assets).sort(), ['releaseId','installer','legacyInstaller','archive'].sort(), 'explicit release asset mapping');
    assert.equal(assets.releaseId, value.releaseId, 'all assets belong to the same release');
    const validateAsset = (asset, name, displayName) => {
      assert.deepEqual(Object.keys(asset).sort(), ['fileName','displayName','url','size','sha256'].sort(), 'release asset fields');
      assert.equal(asset.fileName, name);
      assert.equal(asset.displayName, displayName, 'Chinese versioned display name');
      assert.equal(asset.url, `${releases}download/${tag}/${encodeURIComponent(name)}`, 'asset must use this release and exact filename');
      assert.ok(Number.isSafeInteger(asset.size) && asset.size >= 2 && asset.size <= 2147483648, 'asset size');
      assert.match(asset.sha256, /^[a-f0-9]{64}$/);
    };
    validateAsset(assets.installer, `SimpleDownload-${value.version}-Windows-Setup.exe`, `简单下载-${value.version}.exe`);
    validateAsset(assets.legacyInstaller, `SimpleDownload-${value.version}-Windows-Setup.exe`, `简单下载-${value.version}.exe`);
    validateAsset(assets.archive, `SimpleDownload-${value.version}.zip`, `简单下载-${value.version}.zip`);
    assert.deepEqual(assets.installer, assets.legacyInstaller, 'website and legacy client share one installer asset');
    for (const asset of [assets.installer, assets.legacyInstaller]) {
      assert.equal(asset.size, value.size, 'primary and compatibility installers have identical bytes');
      assert.equal(asset.sha256, value.sha256, 'primary and compatibility installers have identical digest');
    }
    assert.equal(assets.legacyInstaller.url, value.installerUrl);
    assert.ok(work.links.some(link => link.kind === 'download' && link.href === assets.installer.url && link.label === assets.installer.displayName), 'primary download shows the Chinese installer name and uses its actual remote URL');
    assert.ok(work.links.some(link => link.kind === 'download' && link.href === assets.archive.url && link.label === assets.archive.displayName), 'archive download shows the Chinese ZIP name and uses its actual remote URL');
  } else {
    assert.ok(work.links.some(link => link.kind === 'download' && link.href === value.installerUrl), 'legacy entry download must match immutable manifest package');
  }
  assert.ok(work.links.some(link => link.href === value.releasePageUrl), 'release page must match');
  return value;
}

export async function verifySoftwareUpdates(root, { requireManifest = false, sourceRoot } = {}) {
  const filename = path.join(root, windowsManifest);
  const exists = await access(filename).then(() => true, () => false);
  if (!exists) {
    assert.ok(!requireManifest, 'published update manifest missing');
    if (sourceRoot) assert.equal(await access(path.join(sourceRoot, windowsManifest)).then(() => true, () => false), false, 'source update manifest omitted from build');
    return { published: false };
  }
  const text = await readFile(filename, 'utf8'); assert.ok(Buffer.byteLength(text) <= 65536);
  const result = validateSoftwareUpdate(JSON.parse(text), JSON.parse(await readFile(path.join(root, 'site/works.json'), 'utf8')));
  if (sourceRoot) assert.equal(text, await readFile(path.join(sourceRoot, windowsManifest), 'utf8'), 'built manifest differs from source');
  return { published: true, releaseId: result.releaseId };
}
