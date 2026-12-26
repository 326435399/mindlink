import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import {
  formatVideoTime,
  formatClipTime,
  parseVideoTimeInput,
  normalizeVideoClip,
  videoClipBounds,
  normalizeVideoRegions,
  normalizeVideoBookmarks,
  VIDEO_BOOKMARK_LIMIT,
  flattenVideoRegions,
  ancestorVideoRegions,
  regionBounds,
  clampVideoTime,
  stepVideoTime,
  frameStepSeconds,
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
  // 大量区域标签：50 条全部保留，上限 2000
  const many = Array.from({ length: 50 }, (_, i) => ({ label: '区' + i, start: i, end: i + 1 }));
  assert.equal(normalizeVideoRegions(many).length, 50);
  const huge = Array.from({ length: 2100 }, (_, i) => ({ label: '区' + i, start: i, end: i + 1 }));
  assert.equal(normalizeVideoRegions(huge).length, 2000);
  // 时长夹紧
  assert.deepEqual(regionBounds({ start: 8, end: 20 }, 12), { start: 8, end: 12 });
});

test('片段嵌套：parent 必须在父片段范围内、超界/坏父/环降级为顶层；thumb 仅接受 /assets/ 地址', () => {
  const list = normalizeVideoRegions([
    { id: 'p', label: '父片段', start: 0, end: 30, thumb: '/assets/abc.jpg' },
    { id: 'c', label: '子片段', start: '5', end: 20, parent: 'p', thumb: '/assets/c.jpg' },
    { id: 'c2', label: '越界子', start: 25, end: 35, parent: 'p' },
    { id: 'c3', label: '坏父', start: 1, end: 2, parent: 'nope' },
    { id: 'x', label: '环A', start: 0, end: 10, parent: 'y' },
    { id: 'y', label: '环B', start: 0, end: 10, parent: 'x' },
    { id: 't', label: '坏缩略图', start: 0, end: 1, thumb: 'javascript:alert(1)' },
  ]);
  const byId = new Map(list.map((r) => [r.id, r]));
  assert.equal(byId.get('p').thumb, '/assets/abc.jpg');
  assert.equal(byId.get('c').parent, 'p');
  assert.equal(byId.get('c').thumb, '/assets/c.jpg');
  assert.equal('parent' in byId.get('c2'), false, '超出父片段范围的子片段不能保留 parent');
  assert.equal(byId.get('c2').end, 35);
  assert.equal('parent' in byId.get('c3'), false);
  assert.equal('parent' in byId.get('x'), false);
  assert.equal('parent' in byId.get('y'), false);
  assert.equal('thumb' in byId.get('t'), false);

  // 扁平排序：父片段后面紧跟子片段，带深度与路径；可反查祖先链
  const ordered = flattenVideoRegions(list);
  assert.deepEqual(ordered.map((x) => x.region.id).slice(0, 2), ['p', 'c']);
  assert.equal(ordered.find((x) => x.region.id === 'c').depth, 1);
  assert.deepEqual(ordered.find((x) => x.region.id === 'c').path, ['父片段', '子片段']);
  assert.deepEqual(ancestorVideoRegions(list, 'c').map((r) => r.id), ['p']);
  assert.equal(ordered.length, list.length);

  // 三层嵌套：孙片段范围在子片段内
  const deep = normalizeVideoRegions([
    { id: 'a', label: 'A', start: 0, end: 100 },
    { id: 'b', label: 'B', start: 10, end: 80, parent: 'a' },
    { id: 'c', label: 'C', start: 20, end: 50, parent: 'b' },
    { id: 'd', label: 'D越界', start: 60, end: 90, parent: 'b' }, // b 的终点 80 → 不能挂 b
  ]);
  const dm = new Map(deep.map((r) => [r.id, r]));
  assert.equal(dm.get('b').parent, 'a');
  assert.equal(dm.get('c').parent, 'b');
  assert.equal('parent' in dm.get('d'), false);
});

test('片段子节点区间：normalizeVideoClip / videoClipBounds / formatClipTime', () => {
  assert.deepEqual(normalizeVideoClip({ start: 0.1, end: 1.5 }), { start: 0.1, end: 1.5 });
  assert.deepEqual(normalizeVideoClip({ start: '1:05', end: 70.555 }), { start: 65, end: 70.56 });
  assert.deepEqual(normalizeVideoClip({ start: -3, end: 2 }), { start: 0, end: 2 });
  assert.equal(normalizeVideoClip({ start: 5, end: 5 }), null);
  assert.equal(normalizeVideoClip({ start: 5, end: 4 }), null);
  assert.equal(normalizeVideoClip({ start: 'abc', end: 4 }), null);
  assert.equal(normalizeVideoClip(null), null);
  // 夹进视频时长
  assert.deepEqual(videoClipBounds({ start: 8, end: 20 }, 12), { start: 8, end: 12 });
  assert.deepEqual(videoClipBounds({ start: 0.4, end: 0.9 }, 2), { start: 0.4, end: 0.9 });
  assert.equal(videoClipBounds({ start: 3, end: 4 }, 2), null);
  assert.equal(videoClipBounds(null, 2), null);
  // 短片段显示保留 1 位小数，整秒不显示小数
  assert.equal(formatClipTime(0.1), '0:00.1');
  assert.equal(formatClipTime(1.5), '0:01.5');
  assert.equal(formatClipTime(65), '1:05');
  assert.equal(formatClipTime(65.9), '1:05.9');
  assert.equal(formatClipTime(59.96), '1:00');
});

test('逐帧步进：按帧率前后移动并夹在视频时长内', () => {
  assert.equal(frameStepSeconds(), 1 / 30);
  assert.equal(frameStepSeconds(60), 1 / 60);
  assert.equal(frameStepSeconds(0), 1 / 30);
  assert.equal(frameStepSeconds(-5), 1 / 30);
  assert.equal(stepVideoTime(1, 1, 30), 1.033);
  assert.equal(stepVideoTime(1, -1, 30), 0.967);
  assert.equal(stepVideoTime(1, 1, 60), 1.017);
  assert.equal(stepVideoTime(0, -1, 30), 0);
  assert.equal(stepVideoTime(9.995, 1, 30, 10), 10);
  assert.equal(clampVideoTime(-3, 10), 0);
  assert.equal(clampVideoTime(99, 10), 10);
  assert.equal(clampVideoTime(2.34567, 10), 2.346);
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
          { id: 'seg1', label: '开篇', start: 0, end: 12.5, thumb: '/assets/thumb1.jpg' },
          { id: 'seg2', label: '重点', start: '1:00', end: 75 },
          { id: 'seg1a', label: '开篇里的细节', start: 2, end: 6, parent: 'seg1', thumb: 'https://bad/x.jpg' },
          { id: 'bad', label: '区间反了', start: 10, end: 5 },
          { id: 'badchild', label: '越界子', start: 20, end: 25, parent: 'seg1' },
        ],
      }],
    },
    links: {},
  };
  vault.save(map.id, { title: '视频区域测试', data, links: {} });
  const saved = vault.get(map.id).data.nodeData.media[0];
  assert.equal(saved.subtitle.url, vtt.url);
  assert.equal(saved.subtitle.name, '字幕.vtt');
  assert.equal(saved.regions.length, 4);
  assert.deepEqual(saved.regions[0], { id: 'seg1', label: '开篇', start: 0, end: 12.5, thumb: '/assets/thumb1.jpg' });
  assert.equal(saved.regions[1].id, 'seg2');
  assert.equal(saved.regions[1].start, 60);
  assert.equal(saved.regions[1].end, 75);
  assert.equal(saved.regions[2].id, 'seg1a');
  assert.equal(saved.regions[2].parent, 'seg1');
  assert.equal('thumb' in saved.regions[2], false, '非 /assets/ 缩略图地址应丢弃');
  assert.equal(saved.regions[3].id, 'badchild');
  assert.equal('parent' in saved.regions[3], false, '父片段超出自身范围应降级为顶层片段');
});

test('Vault：片段子节点视频保留 clip / poster；非法 clip 丢弃；poster 仅接受 /assets/', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-vclip-'));
  const vault = new Vault(dir);
  const map = vault.create('片段子节点测试');
  const data = {
    nodeData: {
      id: 'r', topic: '根',
      media: [{ kind: 'video', url: '/assets/demo.mp4', name: 'demo.mp4' }],
      children: [
        {
          id: 'c1', topic: '片段 1',
          media: [{ kind: 'video', url: '/assets/demo.mp4', name: 'demo.mp4', clip: { start: 0.1, end: 1.5 }, poster: '/assets/poster.jpg' }],
          children: [
            { id: 'c2', topic: '片段 2', media: [{ kind: 'video', url: '/assets/demo.mp4', clip: { start: 0.4, end: 0.9 }, poster: 'javascript:alert(1)' }] },
          ],
        },
        {
          id: 'bad', topic: '坏片段',
          media: [{ kind: 'video', url: '/assets/demo.mp4', clip: { start: 5, end: 2 }, poster: 'https://evil/x.jpg' }],
        },
      ],
    },
    links: {},
  };
  vault.save(map.id, { title: '片段子节点测试', data, links: {} });
  const root = vault.get(map.id).data.nodeData;
  const c1 = root.children[0];
  const c2 = c1.children[0];
  const bad = root.children[1];
  assert.deepEqual(c1.media[0].clip, { start: 0.1, end: 1.5 });
  assert.equal(c1.media[0].poster, '/assets/poster.jpg');
  assert.equal(c1.media[0].url, root.media[0].url, '片段子节点与父节点共用同一份原视频');
  assert.deepEqual(c2.media[0].clip, { start: 0.4, end: 0.9 });
  assert.equal('poster' in c2.media[0], false);
  assert.equal('clip' in bad.media[0], false);
  assert.equal('poster' in bad.media[0], false);
});

test('视频书签清洗：时间点 / 范围段 / id 去重 / 默认名 / 上限', () => {
  const list = normalizeVideoBookmarks([
    { id: 'b1', label: ' 关键起跳\t动作 ', at: '1:05', end: 70.555 },
    { id: 'b1', label: '', at: 12 },
    { label: '坏位置', at: 'abc' },
    { label: '终点等于起点', at: 50, end: 50 },
    { label: '负位置', at: -5 },
    { label: '终点更早', at: 20, end: 10 },
    { label: '终点字符串', at: 30, end: '0:45' },
    null, 'x', {},
  ]);
  assert.equal(list.length, 6);
  assert.deepEqual(list[0], { id: 'b1', label: '关键起跳 动作', at: 65, end: 70.56 });
  assert.equal(list[1].label, '书签');
  assert.notEqual(list[1].id, 'b1');
  assert.equal(list[1].at, 12);
  assert.equal('end' in list[1], false);
  assert.equal(list[2].at, 50);
  assert.equal('end' in list[2], false);
  assert.equal(list[3].at, 0);
  assert.equal('end' in list[3], false);
  assert.equal(list[4].at, 20);
  assert.equal('end' in list[4], false);
  assert.equal(list[5].end, 45);
  assert.equal(list[5].at, 30);
  // 不修改原数组
  const src = [{ label: 'a', at: 1 }];
  const out = normalizeVideoBookmarks(src);
  assert.equal(src[0].label, 'a');
  assert.ok(out[0].id.startsWith('vb'));
  // 上限
  const many = Array.from({ length: VIDEO_BOOKMARK_LIMIT + 20 }, (_, i) => ({ label: 'b' + i, at: i }));
  assert.equal(normalizeVideoBookmarks(many).length, VIDEO_BOOKMARK_LIMIT);
  // 非数组 / 空值
  assert.deepEqual(normalizeVideoBookmarks(null), []);
  assert.deepEqual(normalizeVideoBookmarks(undefined), []);
  assert.deepEqual(normalizeVideoBookmarks('x'), []);
});
