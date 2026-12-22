#!/usr/bin/env python3
# 扫描 XMind 源目录，生成知识库语料索引 kb/corpus.json（标题/分支/标签/备注/关键词/重复检测）
import os, sys, json, zipfile, re, hashlib, time, math
from collections import Counter

ROOT = os.environ.get('XMIND_ROOT', r'C:/BaiduSyncdisk/思维导图')
KB_DIR = os.environ.get('MINDLINK_KB', r'E:/学习的思考/mindlink/kb')
OUT = os.path.join(KB_DIR, 'corpus.json')
IMPORTED = os.path.join(KB_DIR, 'imported.jsonl')

CJK = r'\u4e00-\u9fff'
RE_LATIN = re.compile(r'[A-Za-z][A-Za-z0-9+#._-]{1,24}')
RE_CJK_RUN = re.compile(f'[{CJK}]{{2,}}')
STOP_LATIN = set('''the and for with from that this these those you your are was were will can could should would have has had not but into about over under more most other others when where which while how what why who whom whose also than then them their there here each such only just like make made using used use one two three all any some very much many much edit'''.split())
STOP_CJK = set('''我们 你们 他们 可以 这个 那个 这些 那些 一个 一些 使用 如何 怎么 什么 进行 通过 需要 问题 时候 以及 或者 然后 如果 因为 所以 但是 就是 不是 没有 自己 其中 主要 包括 其他 下面 上面 里面 后面 前面 之后 之前 现在 开始 结束 完成 效果 设置 属性 选项 功能 模式 操作 方法 步骤 注意 记得 一定 一定 可能 应该 必须 非常 比较 相对 直接 间接 一般 通常 默认 自动 手动 支持 提供 显示 打开 关闭 点击 选择 输入 输出 添加 删除 修改 调整 创建 生成 加载 保存 文件 目录 路径 部分 内容 相关 视频 教程 学习 笔记 总结 记录 时候 之前 之后 里面 外面 上方 下方 左边 右边 这里 那里 这样 那样 这种 那种 不能 不要 不用 不会 没有 还有 只是 只有 为了 由于 关于 对于 根据 按照 比如 例如 比如 等等 一些 一样 不同 相同 很多 更多 最好 建议 参考 查看 参考 文档 资料 链接 网站 地址 官网 说明 介绍 讲解 演示 例子 示例 案例'''.split())
BOUNDARY_STOP = set('的了和与或在用对为把被给到就也都很要会能可让使及等之其于而但且因所如若则是有这那我你他她它个们中上下里后前时些啊吧呢吗呀着过并还只才再又更最太极')
RE_PUNCT = re.compile(r'[，。、；：！？,.;:!?\(\)（）\[\]【】《》<>"\'“”‘’|\\/—\-]+')

RE_SPLIT_CHUNK = re.compile(r'[^A-Za-z0-9+#._\-\u4e00-\u9fff]+')
RE_LEAD_NUM = re.compile(r'^(?:\d+|[一二三四五六七八九十]+)[、.．)）:：\s]+')

def tokens_from_text(text, weight, counter, whole_weight=None):
    """整词短语关键词：按标点/空白切块，保留 2-16 字的短概念词 + 英文术语（不做字符滑窗，避免「钥密 / 钥密码」这类碎片）"""
    if not text:
        return
    text = str(text)
    for m in RE_LATIN.finditer(text):
        w = m.group(0).lower().strip('._-')
        if len(w) < 2 or w.isdigit() or w in STOP_LATIN:
            continue
        counter[w] += weight
    for raw in RE_SPLIT_CHUNK.split(text):
        chunk = raw.strip().strip('._-+')
        chunk = RE_LEAD_NUM.sub('', chunk).strip()
        if not chunk or len(chunk) < 2 or len(chunk) > 16:
            continue
        if not re.search(f'[{CJK}]', chunk) and len(chunk) < 2:
            continue
        if chunk.lower() in STOP_LATIN or chunk in STOP_CJK or chunk.lower() in STOP_CJK:
            continue
        if len(set(chunk)) == 1 or re.fullmatch(r'[0-9\-+.:_/]+', chunk):
            continue
        if chunk in ('分支主题', '主题名', '子主题', '中心主题', '未命名', '未命名主题', '自由主题', '备注'):
            continue
        counter[chunk] += weight * (2.5 if whole_weight is None else whole_weight)

def clean_note(n):
    if not n:
        return ''
    if isinstance(n, str):
        return n
    if isinstance(n, dict):
        if isinstance(n.get('plain', {}).get('content'), str):
            return n['plain']['content']
        if isinstance(n.get('realHTML', {}).get('content'), str):
            return re.sub(r'<[^>]+>', ' ', n['realHTML']['content'])
    return ''

def analyze_file(full):
    rel = os.path.relpath(full, ROOT).replace('\\', '/')
    title = os.path.splitext(os.path.basename(full))[0]
    dir_rel = os.path.dirname(rel).replace('\\', '/')
    folder = ('思维导图/' + dir_rel) if dir_rel and dir_rel != '.' else '思维导图'
    info = {
        'rel': rel, 'folder': folder, 'title': title, 'size': os.path.getsize(full),
        'status': 'ok', 'nodeCount': 0, 'depth': 0, 'rootTopic': '', 'rootId': '', 'branches': [],
        'notesCount': 0, 'notesChars': 0, 'labels': [], 'hrefs': [], 'imageCount': 0,
        'summary': '', 'textChars': 0, 'dupHash': '',
    }
    try:
        zf = zipfile.ZipFile(full)
        names = zf.namelist()
        if 'content.json' not in names:
            info['status'] = 'legacy-xmind8' if 'content.xml' in names else 'invalid'
            return info, None
        data = json.loads(zf.read('content.json').decode('utf-8'))
        if isinstance(data, dict):
            sheets = data.get('sheets') or [data]
        else:
            sheets = data
        sheet = sheets[0] if sheets else {}
        root = sheet.get('rootTopic') or {}
        info['rootTopic'] = str(root.get('title') or '')
        info['rootId'] = str(root.get('id') or '')
        counter = Counter()
        # 标题与文件夹名权重高
        tokens_from_text(title, 4, counter)
        tokens_from_text(info['rootTopic'], 4, counter)
        label_counter = Counter()
        hrefs = []
        notes_samples = []
        branches = []
        # 递归遍历
        stack = [(root, 0, None)]
        node_count = 0
        max_depth = 0
        while stack:
            node, depth, parent_branch = stack.pop()
            node_count += 1
            max_depth = max(max_depth, depth)
            t = str(node.get('title') or '')
            info['textChars'] += len(t)
            if depth == 1:
                kids = (node.get('children') or {}).get('attached') or []
                if len(branches) < 80:
                    branches.append({
                        'id': str(node.get('id') or ''),
                        'topic': t[:120],
                        'childCount': len(kids),
                        'children': [str(k.get('title') or '')[:40] for k in kids[:5]],
                    })
                tokens_from_text(t, 3, counter, whole_weight=2)
            elif depth >= 2:
                tokens_from_text(t, 1 if len(t) <= 40 else 0.4, counter)
            if node.get('labels'):
                for l in node['labels']:
                    lab = str(l if isinstance(l, str) else (l or {}).get('text', '')).strip()
                    if lab:
                        label_counter[lab] += 1
                        tokens_from_text(lab, 5, counter, whole_weight=3)
            note = clean_note(node.get('notes'))
            if note.strip():
                info['notesCount'] += 1
                info['notesChars'] += len(note)
                if len(notes_samples) < 3:
                    notes_samples.append(re.sub(r'\s+', ' ', note).strip()[:240])
                tokens_from_text(note[:3000], 0.35, counter, whole_weight=0.7)
            href = node.get('href')
            if isinstance(href, str) and href.strip():
                hrefs.append(href.strip()[:300])
            if isinstance(node.get('image'), dict):
                info['imageCount'] += 1
            kids = (node.get('children') or {}).get('attached') or []
            for k in reversed(kids):
                stack.append((k, depth + 1, parent_branch))
        info['nodeCount'] = node_count
        info['depth'] = max_depth
        info['branches'] = branches
        info['labels'] = label_counter.most_common(12)
        info['hrefCount'] = len(hrefs)
        info['hrefs'] = hrefs[:40]
        parts = [info['rootTopic']] if info['rootTopic'] else []
        parts += [b['topic'] for b in branches[:6]]
        summ = ' ｜ '.join([p for p in parts if p])
        if notes_samples:
            summ += ('。备注：' + notes_samples[0][:160])
        info['summary'] = summ[:480]
        # 结构指纹用于精确重复检测（忽略 id，只取主题层级）
        sig_parts = []
        def sig(node, d):
            if d > 6 or len(sig_parts) > 800:
                return
            sig_parts.append(str(node.get('title') or '').strip())
            for k in ((node.get('children') or {}).get('attached') or []):
                sig(k, d + 1)
        sig(root, 0)
        info['dupHash'] = hashlib.sha1('\x1f'.join(sig_parts).encode('utf-8')).hexdigest()[:16]
        return info, counter
    except Exception as e:
        info['status'] = 'error'
        info['error'] = str(e)[:200]
        return info, None

def main():
    os.makedirs(KB_DIR, exist_ok=True)
    imported = {}
    if os.path.exists(IMPORTED):
        for line in open(IMPORTED, encoding='utf-8'):
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
                if rec.get('created'):
                    imported[rec['rel']] = rec['created'][0]
            except Exception:
                pass
    files = []
    for dp, dn, fn in os.walk(ROOT):
        for f in fn:
            if f.lower().endswith('.xmind'):
                files.append(os.path.join(dp, f))
    files.sort(key=lambda p: os.path.relpath(p, ROOT).replace('\\', '/'))
    print('scanning', len(files), 'files...', flush=True)
    t0 = time.time()
    maps = []
    counters = []
    for i, full in enumerate(files):
        info, counter = analyze_file(full)
        m = imported.get(info['rel'])
        if m:
            info['mapId'] = m.get('id')
            info['mapTitle'] = m.get('title')
            info['fileName'] = m.get('fileName')
        maps.append(info)
        counters.append(counter)
        if (i + 1) % 50 == 0:
            print('  analyzed', i + 1, '/', len(files), 'elapsed', round(time.time() - t0, 1), 's', flush=True)
    # 文档频率 + TF-IDF 关键词
    N = max(1, len(maps))
    df = Counter()
    for c in counters:
        if not c:
            continue
        for term in c.keys():
            df[term] += 1
    for info, c in zip(maps, counters):
        if not c:
            info['keywords'] = []
            continue
        scored = []
        for term, tf in c.items():
            d = df[term]
            if d <= 1 and tf < 2:
                continue
            idf = math.log((N + 1) / (d + 1)) + 1.0
            score = (1 + math.log(1 + tf)) * idf
            # 2 字词稍微加权，长词降噪
            scored.append((score, term, d))
        scored.sort(reverse=True)
        info['keywords'] = [[t, round(s, 2)] for s, t, d in scored[:24]]
    # 重复检测
    by_title = {}
    by_hash = {}
    for info in maps:
        if info['status'] != 'ok':
            continue
        by_title.setdefault(info['title'], []).append(info['rel'])
        if info['nodeCount'] >= 5:
            by_hash.setdefault(info['dupHash'], []).append(info['rel'])
    duplicates = {
        'byTitle': [{'title': k, 'rels': v} for k, v in by_title.items() if len(v) > 1],
        'byStructure': [{'hash': k, 'rels': v} for k, v in by_hash.items() if len(v) > 1],
    }
    out = {
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'root': ROOT, 'total': len(maps),
        'ok': sum(1 for m in maps if m['status'] == 'ok'),
        'failed': [{'rel': m['rel'], 'status': m['status'], 'error': m.get('error', '')} for m in maps if m['status'] != 'ok'],
        'importedCount': sum(1 for m in maps if m.get('mapId')),
        'duplicates': duplicates,
        'maps': maps,
    }
    json.dump(out, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False)
    print('done', out['total'], 'ok', out['ok'], 'imported', out['importedCount'], 'dupTitleGroups', len(duplicates['byTitle']), 'dupStructGroups', len(duplicates['byStructure']), 'elapsed', round(time.time() - t0, 1), 's')
    print('wrote', OUT)

if __name__ == '__main__':
    main()
