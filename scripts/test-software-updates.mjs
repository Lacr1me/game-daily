import assert from 'node:assert/strict';
import { access, readFile, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validateSoftwareUpdate, verifySoftwareUpdates } from './lib/software-updates.mjs';
import { verifyPublishedMedia } from './public-media.mjs';

const relativeManifest = 'updates/simple-download-windows/latest.json';

async function selfTest() {
  const value = { schemaVersion:1,appId:'simple-download-windows',channel:'stable',platform:'windows',architecture:'x64',version:'0.2.1',releaseId:'fixture-0001',releaseCreatedAtUtc:'2026-10-17T00:00:00Z',publishedAtUtc:'2026-10-17T01:00:00Z',notes:'Controlled fixture only',fileName:'简单下载.exe',size:8,sha256:'1'.repeat(64),installerUrl:'https://github.com/Lacr1me/springhues-releases/releases/download/simple-download-windows-v0.2.1-fixture-0001/SimpleDownload-0.2.1-Windows-Setup.exe',releasePageUrl:'https://github.com/Lacr1me/springhues-releases/releases/tag/simple-download-windows-v0.2.1-fixture-0001' };
  const works = { works:[{slug:'simple-download-windows',version:'0.2.1',links:[{kind:'download',href:value.installerUrl},{kind:'source',href:value.releasePageUrl}]}] };
  validateSoftwareUpdate(value, works);
  let checks = 1;
  for (const mutation of [{platform:'android'},{architecture:'arm64'},{schemaVersion:2},{version:'0.2.1-beta'},{releaseId:'../invalid'},{size:0},{sha256:'bad'},{fileName:'run.cmd'},{installerUrl:value.installerUrl.replace('Lacr1me','someone')},{releasePageUrl:value.releasePageUrl+'-other'},{publishedAtUtc:'bad'},{unexpected:true}]) { assert.throws(() => validateSoftwareUpdate({...value,...mutation}, works)); checks++; }
  assert.throws(() => validateSoftwareUpdate(value, {works:[]})); checks++;
  // Keep the legacy schema consumed by published 0.2.1 clients. Only website metadata
  // carries Chinese display names and exact ASCII remote names; no new manifest fields.
  const assetBase = value.installerUrl.slice(0, value.installerUrl.lastIndexOf('/') + 1);
  const releaseAssets = {
    releaseId:value.releaseId,
    installer:{fileName:'SimpleDownload-0.2.1-Windows-Setup.exe',displayName:'简单下载-0.2.1.exe',url:value.installerUrl,size:value.size,sha256:value.sha256},
    legacyInstaller:{fileName:'SimpleDownload-0.2.1-Windows-Setup.exe',displayName:'简单下载-0.2.1.exe',url:value.installerUrl,size:value.size,sha256:value.sha256},
    archive:{fileName:'SimpleDownload-0.2.1.zip',displayName:'简单下载-0.2.1.zip',url:assetBase+'SimpleDownload-0.2.1.zip',size:4,sha256:'2'.repeat(64)}
  };
  const mappedWorks = {works:[{slug:'simple-download-windows',version:value.version,releaseAssets,links:[
    {kind:'download',label:releaseAssets.installer.displayName,href:releaseAssets.installer.url},{kind:'download',label:releaseAssets.archive.displayName,href:releaseAssets.archive.url},{kind:'visit',href:value.releasePageUrl}
  ]}]};
  validateSoftwareUpdate(value,mappedWorks); checks++;
  for (const mutation of [
    work => { work.releaseAssets.releaseId = 'different-0001'; },
    work => { work.releaseAssets.installer.sha256 = '3'.repeat(64); },
    work => { work.releaseAssets.legacyInstaller.size++; },
    work => { work.releaseAssets.installer.url = work.releaseAssets.installer.url.replace('Lacr1me','someone'); },
    work => { work.releaseAssets.archive.fileName = 'SimpleDownload-0.2.0.zip'; },
    work => { work.releaseAssets.installer.displayName = '简单下载-0.2.0.exe'; },
    work => { work.releaseAssets.installer.url = assetBase + encodeURIComponent('简单下载-0.2.1.exe'); },
    work => { work.links[0].label = work.releaseAssets.installer.fileName; },
    work => { work.releaseAssets.installer.url += '?download=1'; },
    work => { work.links = work.links.filter(link => link.href !== work.releaseAssets.installer.url); },
    work => { work.links = work.links.filter(link => link.href !== work.releaseAssets.archive.url); },
    work => { work.releaseAssets.installer.fileName = 'SimpleDownload-0.2.1.exe'; work.releaseAssets.installer.url = assetBase + 'SimpleDownload-0.2.1.exe'; }
  ]) {
    const changed = structuredClone(mappedWorks); mutation(changed.works[0]);
    assert.throws(() => validateSoftwareUpdate(value,changed)); checks++;
  }
  assert.throws(() => validateSoftwareUpdate({...value,fileName:'简单下载-0.2.1.exe'},mappedWorks)); checks++;
  assert.throws(() => validateSoftwareUpdate({...value,installerUrl:assetBase+encodeURIComponent('简单下载-0.2.1.exe')},mappedWorks)); checks++;
  const directory = await mkdtemp(path.join(tmpdir(), 'simple-download-update-'));
  try {
    // Execute the real build script in a small isolated source tree, never alter production dist.
    for (const name of ['site','vendor','works','assets/hero/web','assets/fonts','messages','privacy','game','minsheng','game-brief-assets','brand-assets','data/minsheng','data/.pending','downloads/game','downloads/minsheng','updates/simple-download-windows']) await mkdir(path.join(directory,name),{recursive:true});
    for (const name of ['index.html','THIRD-PARTY-NOTICES.txt','message-config.js','message-client.js','styles.css','brand.css','site-shell.js','app.js']) await writeFile(path.join(directory,name),'');
    await writeFile(path.join(directory,relativeManifest),JSON.stringify(value)); await writeFile(path.join(directory,'site/works.json'),JSON.stringify(works));
    const fixture = (name, content) => writeFile(path.join(directory, name), content);
    const output = path.join(directory, 'dist');
    const oldStats = {visits: 8, visitors: 8, updated: '2026-01-01T00:00:00Z'};
    await fixture('data/scene-stats.json', JSON.stringify(oldStats));
    await fixture('data/embedded.js', '// game-brief-assets/draft.jpg');
    await fixture('data/.pending/draft.json', '{"image":"game-brief-assets/draft.jpg"}');
    await fixture('data/2099-01-01.json', '{"image":"game-brief-assets/draft.jpg"}');
    await fixture('game-brief-assets/draft.jpg', 'unpublished');
    await fixture('game-brief-assets/news.jpg', 'news');
    await fixture('game-brief-assets/static.webp', 'static');
    await fixture('game/index.html', '<img src="../game-brief-assets/static.webp?v=1">');
    for (const [channel, dir, date] of [['game', 'data', '2026-10-17'], ['minsheng', 'data/minsheng', '2026-10-18']]) {
      const file = dir + '/' + date + '.json';
      await fixture(dir + '/index.json', JSON.stringify({editions: [{date, file}]}));
      await fixture(file, channel === 'game' ? '{"news":[{"image":"game-brief-assets/news.jpg"}]}' : '{}');
      await fixture('downloads/' + channel + '/' + date + '.png', channel);
      await fixture('downloads/' + channel + '/2099-01-01.png', 'draft');
    }
    const builder = path.join(path.dirname(fileURLToPath(import.meta.url)), 'build-site.mjs');
    const runBuilder = counter => {
      // Exercise the CLI with deterministic upstream data, even on an offline runner.
      const stub = 'globalThis.fetch = async () => Response.json(' + JSON.stringify(counter) + ');';
      return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(stub), builder], {cwd: directory, encoding: 'utf8'});
    };
    const buildFixture = async counter => {
      const build = runBuilder(counter);
      assert.equal(build.status, 0, build.stderr); checks++;
      return JSON.parse(await readFile(path.join(output, 'data/scene-stats.json'), 'utf8'));
    };
    assert.deepEqual(await buildFixture({count: '1,23'}), oldStats); checks++;
    // 公开镜像无后台也能构建。主站不得漏拷后台，更不能顺带复制旧皮肤和私有文件。
    await assert.rejects(access(path.join(output, 'admin')), {code: 'ENOENT'}); checks++;
    await mkdir(path.join(directory, 'supabase'));
    const incomplete = runBuilder({count: 100});
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /admin[\\/]messages[\\/]index\.html/); checks++;
    await mkdir(path.join(directory, 'admin/messages'), {recursive: true});
    const adminFiles = ['index.html', 'pages-admin.css', 'app.js', 'client.js', 'recovery.js', 'passkeys.js'];
    for (const name of [...adminFiles, 'admin.css', 'private.txt']) await fixture('admin/messages/' + name, name);
    await fixture('portal.css', 'retired');
    const counters = await buildFixture({count: '1,234', count_unique: '1,111'});
    assert.equal(counters.visits, 1234); checks++;
    assert.equal(counters.visitors, 1111); checks++;
    const visitors = await buildFixture({count: '2,345'});
    assert.equal(visitors.visitors, 2345); checks++;
    for (const name of adminFiles) {
      assert.equal(await readFile(path.join(output, 'admin/messages', name), 'utf8'), name); checks++;
    }
    for (const name of ['portal.css', 'admin/messages/admin.css', 'admin/messages/private.txt']) {
      await assert.rejects(access(path.join(output, name)), {code: 'ENOENT'}); checks++;
    }
    await verifyPublishedMedia(output); checks++;
    for (const name of ['downloads/game/2026-10-17.png', 'downloads/minsheng/2026-10-18.png', 'game-brief-assets/static.webp', 'game-brief-assets/news.jpg']) {
      await access(path.join(output, name)); checks++;
    }
    for (const name of ['downloads/game/2099-01-01.png', 'downloads/minsheng/2099-01-01.png', 'game-brief-assets/draft.jpg', 'data/2099-01-01.json']) {
      const extra = path.join(output, name);
      await assert.rejects(access(extra), {code: 'ENOENT'}); checks++;
      await writeFile(extra, 'draft');
      await assert.rejects(verifyPublishedMedia(output), error => error.message.includes(name)); checks++;
      await rm(extra);
    }
    await assert.rejects(access(path.join(output, 'data/.pending')), {code: 'ENOENT'}); checks++;
    await verifySoftwareUpdates(path.join(directory,'dist'),{requireManifest:true,sourceRoot:directory}); checks++;
    await rm(path.join(directory,'dist',relativeManifest));
    await assert.rejects(() => verifySoftwareUpdates(path.join(directory,'dist'),{sourceRoot:directory})); checks++;
  } finally { await rm(directory,{recursive:true,force:true}); }
  return checks;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checks = await selfTest();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = await verifySoftwareUpdates(root, {requireManifest:process.argv.includes('--require-manifest')});
  console.log(JSON.stringify({checks, ...result}));
}
