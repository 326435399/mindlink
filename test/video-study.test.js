import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import {
  formatVideoTime,
  parseVideoTimeInput,
  normalizeVideoRegions,
  regionBounds,
  decodeSubtitleBytes,
  normalizeSubtitleText,
} from '../public/video-study.js';

test('视频时间格式化 / 解析 与 区域标签清洗', () => {
  assert.equal(formatVideoTime(0), '0:00');
  assert.equal(formatVideoTime(65.9), '1:05');
  assert.equal(formatVideoTime(3661), '1:01:01');
  assert.equal(parseVideoTimeInput('12.5'), 12.5);
  assert.equal(parseVideoTimeInput('1:05'), 65);
  assert.equal(parseVideoTimeInput('01:02:03'), 3723);
  assert.equal(parseVideoTimeInput('1：05'), 65);
  assert.ok(Number.isNaN(parseVideoTimeInput('abc')));
  assert.ok(Number.isNaN(parseVideoTimeInput('-3')));

  const list = normalizeVideoRegions([
    { id: 'a', label: ' 第一段\t关键步骤 ', start: '1:05', end: 70.555 },
    { id: 'a', label: '', start: 10, end: 12 }, // 重复 id 自动换新、空标签兜底
    { label: '无效', start: 5, end: 5 }, // end 必须大于 start
    { label: '负起点', start: -8, end: 2 },
    { label: '缺时间', start: 1 },
    null,
  ]);
  assert.equal(list.length, 3);
  assert.deepEqual(list[0], { id: 'a', label: '第一段 关键步骤', start: 65, end: 70.56 });
  assert.notEqual(list[1].id, 'a');
  assert.equal(list[1].label, '视频区域');
  assert.deepEqual(list[2], { id: list[2].id, label: '负起点', start: 0, end: 2 });
  // 超过 40 条截断
  const many = Array.from({ length: 50 }, (_, i) => ({ label: '区' + i, start: i, end: i + 1 }));
  assert.equal(normalizeVideoRegions(many).length, 40);
  // 时长夹紧
  assert.deepEqual(regionBounds({ start: 8, end: 20 }, 12), { start: 8, end: 12 });
});

test('字幕：SRT 转 WebVTT、VTT 透传、BOM / GBK 解码兜底', () => {
  const srt = '\uFEFF1\r\n00:00:01,500 --> 00:00:04,200\r\n第一句\r\n第二行\r\n\r\n2\r\n00:00:05,000 --> 00:00:07,000\r\nHello\r\n';
  const vtt = normalizeSubtitleText(srt);
  assert.equal(vtt.startsWith('WEBVTT\n\n'), true);
  assert.equal(vtt.includes('00:00:01.500 --> 00:00:04.200'), true);
  assert.equal(vtt.includes('00:00:05.000 --> 00:00:07.000'), true);
  assert.equal(/\n1\n00:00:01/.test(vtt), false, 'SRT 序号行应去掉');
  assert.equal(vtt.includes('第一句\n第二行'), true);

  const already = 'WEBVTT\n\n00:01.000 --> 00:03.000\n中文\n';
  assert.equal(normalizeSubtitleText(already), already);
  assert.equal(normalizeSubtitleText('随便一段没有时间轴的文字'), '');
  assert.equal(normalizeSubtitleText(''), '');

  // 编码兜底：UTF-8 正常；GBK 编码的中文（含非法 UTF-8 字节）回退 GB18030 能读回
  const utf8 = new TextEncoder().encode('中文字幕');
  assert.equal(decodeSubtitleBytes(utf8), '中文字幕');
  const gbk = Uint8Array.from([0xD6, 0xD0, 0xCE, 0xC4, 0xD7, 0xD6, 0xC4, 0xBB]); // 「中文字幕」GBK 字节
  assert.equal(decodeSubtitleBytes(gbk), '中文字幕');
});

test('Vault：视频附件保存 / 读取保留区域标签与字幕引用；清洗非法区域；vtt 可作资产保存', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-vstudy-'));
  const vault = new Vault(dir);
  const map = vault.create('视频区域测试');
  const vtt = vault.saveAsset(Buffer.from('WEBVTT\n\n00:00.000 --> 00:02.000\n你好\n'), { mime: 'text/vtt', filename: '字幕.vtt' });
  assert.equal(vtt.url.endsWith('.vtt'), true);
  assert.equal(vtt.kind, 'file');
  assert.equal(vault.assetPath(vtt.url.slice('/assets/'.length))?.mime, 'text/vtt; charset=utf-8');

  const data = {
    nodeData: {
      id: 'r', topic: '根',
      media: [{
        kind: 'video', url: '/assets/demo.mp4', name: 'demo.mp4',
        subtitle: { url: vtt.url, name: '字幕.vtt' },
        regions: [
          { id: 'seg1', label: '开篇', start: 0, end: 12.5 },
          { id: 'seg2', label: '重点', start: '1:00', end: 75 },
          { id: 'bad', label: '区间反了', start: 10, end: 5 },
        ],
      }],
    },
    links: {},
  };
  vault.save(map.id, { title: '视频区域测试', data, links: {} });
  const saved = vault.get(map.id).data.nodeData.media[0];
  assert.equal(saved.subtitle.url, vtt.url);
  assert.equal(saved.subtitle.name, '字幕.vtt');
  assert.equal(saved.regions.length, 2);
  assert.deepEqual(saved.regions[0], { id: 'seg1', label: '开篇', start: 0, end: 12.5 });
  assert.equal(saved.regions[1].id, 'seg2');
  assert.equal(saved.regions[1].start, 60);
  assert.equal(saved.regions[1].end, 75);
});
