import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { classifyMaterialFile, resolveMaterialAction, materialDocSpec, materialLabel, normalizeMaterialItem } from '../public/materials.js';

test('音频资产：服务端按扩展名/MIME 识别为 audio 并可直接播放；资料注册表按内嵌播放处理', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-audio-'));
  const vault = new Vault(dir);
  const saved = vault.saveAsset(Buffer.from('ID3fake-audio-bytes'), { mime: 'audio/mpeg', filename: '听力练习.mp3' });
  assert.equal(saved.kind, 'audio');
  assert.equal(saved.playable, true);
  assert.equal(saved.mime, 'audio/mpeg');
  assert.ok(saved.url.startsWith('/assets/') && saved.url.endsWith('.mp3'));
  assert.equal(fs.readFileSync(path.join(vault.assetsDir, saved.fileName)).toString(), 'ID3fake-audio-bytes');
  // 流式上传（HTTP 资产上传入口）：同扩展名 mp3 也是 audio
  const tmpFile = path.join(dir, 'upload.tmp');
  fs.writeFileSync(tmpFile, Buffer.from('audio-stream-bytes'));
  const streamed = await vault.saveAssetFromFile(tmpFile, { mime: 'audio/mpeg', filename: '课程录音.mp3', size: 18 });
  assert.equal(streamed.kind, 'audio');
  assert.equal(streamed.playable, true);

  // 资料类型：文件识别 → audio；单击 = 节点内嵌播放；Shift+单击 = 资料窗口；资料窗口规格 docKind=audio
  for (const f of [{ name: 'a.mp3' }, { name: 'b.m4a' }, { name: 'c.wav' }, { name: 'd.flac' }, { name: 'e.ogg' }, { name: 'f.opus', type: 'audio/opus' }]) {
    assert.equal(classifyMaterialFile(f)?.kind, 'audio', JSON.stringify(f));
  }
  assert.equal(resolveMaterialAction('audio', 'click'), 'inline');
  assert.equal(materialLabel('audio'), '音频');
  const spec = materialDocSpec({ kind: 'audio', url: saved.url, name: '听力练习.mp3' });
  assert.equal(spec.docKind, 'audio');
  assert.equal(spec.item.kind, 'audio');
  assert.equal(normalizeMaterialItem({ url: '/assets/x.mp3' }).kind, 'audio');
  // .ogg 现归入音频而不是视频；视频容器仍正常
  assert.equal(classifyMaterialFile({ name: 'v.mp4' })?.kind, 'video');
});
