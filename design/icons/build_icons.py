# -*- coding: utf-8 -*-
"""
Weave 节点图示标签图标 —— Blender 5.3 程序化建模 + EEVEE 渲染（soft-clay 3D 贴纸风）
运行：
  blender.exe -b --factory-startup -P design/icons/build_icons.py
输出：
  public/icons/*.png           最终图标（透明底）
  design/icons/weave-icons.blend  可编辑源文件（全部图标模型排成一排，带相机/灯光/材质）
  design/icons/preview.png     预览拼图（由 tools/icon-sheet.mjs 生成）
"""
import bpy
import math
import os

PI = math.pi
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.environ.get('ICON_OUT') or os.path.join(ROOT, 'public', 'icons')
BLEND_OUT = os.path.join(HERE, 'weave-icons.blend')
os.makedirs(OUT, exist_ok=True)

# ------------------------------------------------------------------ 基础工具
def srgb_lin(v):
    v = v / 255.0
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


_mats = {}


def mat(hexcolor, rough=0.60, name=None):
    key = (hexcolor, rough)
    if key in _mats:
        return _mats[key]
    m = bpy.data.materials.new(name or ('clay_' + hexcolor))
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    hx = hexcolor.lstrip('#')
    r, g, b = (srgb_lin(int(hx[i:i + 2], 16)) for i in (0, 2, 4))
    bsdf.inputs['Base Color'].default_value = (r, g, b, 1)
    bsdf.inputs['Roughness'].default_value = rough
    for k, v in (('Specular IOR Level', 0.30), ('Subsurface Weight', 0.0)):
        if k in bsdf.inputs:
            bsdf.inputs[k].default_value = v
    _mats[key] = m
    return m


bpy.ops.wm.read_factory_settings(use_empty=True)


def load_font(cands):
    for p in cands:
        if os.path.exists(p):
            try:
                return bpy.data.fonts.load(p)
            except Exception as e:  # noqa
                print('font load fail', p, e)
    return None


FONT_CN = load_font([r'C:\Windows\Fonts\msyhbd.ttc', r'C:\Windows\Fonts\simhei.ttf'])
FONT_CN_REG = load_font([r'C:\Windows\Fonts\msyh.ttc', r'C:\Windows\Fonts\simhei.ttf'])
FONT_LATIN = load_font([r'C:\Windows\Fonts\msyhbd.ttc', r'C:\Windows\Fonts\segoeuib.ttf'])


def smooth(ob):
    for p in ob.data.polygons:
        p.use_smooth = True


def sphere(ox, r, loc, m, scale=(1, 1, 1), rot=(0, 0, 0), segs=40, rings=20, name='s'):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segs, ring_count=rings, radius=r,
                                         location=(loc[0] + ox, loc[1], loc[2]))
    ob = bpy.context.active_object
    ob.name = name
    ob.scale = scale
    ob.rotation_euler = rot
    smooth(ob)
    ob.data.materials.append(m)
    return ob


def rounded_box(ox, size, loc, m, bevel=0.08, segs=5, name='b', rot=(0, 0, 0)):
    """size = (w_x, d_y, h_z)"""
    bpy.ops.mesh.primitive_cube_add(size=1, location=(loc[0] + ox, loc[1], loc[2]))
    ob = bpy.context.active_object
    ob.name = name
    ob.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    ob.rotation_euler = rot
    md = ob.modifiers.new('bev', 'BEVEL')
    md.width = bevel
    md.segments = segs
    md.limit_method = 'NONE'
    smooth(ob)
    ob.data.materials.append(m)
    return ob


def cylinder(ox, r, depth, loc, m, bevel=0.08, segs=5, rot=(PI / 2, 0, 0), verts=64, name='cyl'):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth,
                                        location=(loc[0] + ox, loc[1], loc[2]), rotation=rot)
    ob = bpy.context.active_object
    ob.name = name
    md = ob.modifiers.new('bev', 'BEVEL')
    md.width = bevel
    md.segments = segs
    md.limit_method = 'ANGLE'
    md.angle_limit = math.radians(45)
    smooth(ob)
    ob.data.materials.append(m)
    return ob


def text_obj(ox, body, size, loc, m, extrude=0.03, bevel=0.012, font=None, name='t', align='CENTER', rot=None):
    cu = bpy.data.curves.new(name, 'FONT')
    cu.body = body
    cu.font = font or FONT_CN
    cu.size = size
    cu.align_x = align
    cu.align_y = 'CENTER'
    cu.extrude = extrude
    cu.bevel_depth = bevel
    cu.bevel_resolution = 2
    ob = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = (loc[0] + ox, loc[1], loc[2])
    ob.rotation_euler = rot if rot is not None else (PI / 2, 0, 0)
    cu.materials.append(m)
    return ob


def poly_shape(ox, pts, loc, m, extrude=0.05, bevel=0.03, rot=(PI / 2, 0, 0), name='sh', smooth_curve=False):
    """平面形状（局部 XY 画点，绕 X 90° 正对 -Y 相机），挤出 + 圆角"""
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '2D'
    cu.fill_mode = 'BOTH'
    cu.extrude = extrude
    cu.bevel_depth = bevel
    cu.bevel_resolution = 3
    if smooth_curve:
        sp = cu.splines.new('NURBS')
        sp.points.add(len(pts) - 1)
        for i, (x, y) in enumerate(pts):
            sp.points[i].co = (x, y, 0, 1)
        sp.use_cyclic_u = True
        sp.order_u = min(4, len(pts))
        sp.resolution_u = 24
    else:
        sp = cu.splines.new('POLY')
        sp.points.add(len(pts) - 1)
        for i, (x, y) in enumerate(pts):
            sp.points[i].co = (x, y, 0, 1)
        sp.use_cyclic_u = True
    ob = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = (loc[0] + ox, loc[1], loc[2])
    ob.rotation_euler = rot
    cu.materials.append(m)
    return ob


def ellipse_pts(rx, rz, n=14, rot=0.0):
    pts = []
    for i in range(n):
        a = 2 * PI * i / n
        x, z = rx * math.cos(a), rz * math.sin(a)
        if rot:
            x, z = x * math.cos(rot) - z * math.sin(rot), x * math.sin(rot) + z * math.cos(rot)
        pts.append((x, z))
    return pts


def leaf_pts(rx, rz, n=30):
    """叶子形状：中间饱满、两端收尖。"""
    pts = []
    for i in range(n):
        t = 2 * PI * i / n
        x = rx * math.cos(t)
        z = rz * math.sin(t) * (abs(math.sin(t)) ** 0.55)
        pts.append((x, z))
    return pts


def star_pts(r_out=0.58, r_in=0.27, n=5):
    pts = []
    for i in range(n * 2):
        ang = PI / 2 + i * PI / n
        r = r_out if i % 2 == 0 else r_in
        pts.append((r * math.cos(ang), r * math.sin(ang)))
    return pts


def flame_pts():
    # 圆润泪滴火苗（自下而上，底部圆、顶部尖），顺时针一圈
    raw = [
        (0.00, 0.62), (0.10, 0.46), (0.22, 0.28), (0.30, 0.08), (0.31, -0.10),
        (0.25, -0.26), (0.13, -0.38), (0.00, -0.41), (-0.13, -0.38), (-0.25, -0.26),
        (-0.31, -0.10), (-0.30, 0.08), (-0.24, 0.24), (-0.15, 0.36), (-0.07, 0.50),
    ]
    return raw


# ------------------------------------------------------------------ 场景 / 相机 / 灯光
SC = bpy.context.scene
SC.render.engine = 'BLENDER_EEVEE'
SC.render.film_transparent = True
SC.render.image_settings.file_format = 'PNG'
SC.render.image_settings.color_mode = 'RGBA'
SC.render.image_settings.color_depth = '8'
SC.render.image_settings.compression = 55
SC.view_settings.view_transform = 'Standard'
SC.view_settings.look = 'None'
SC.view_settings.exposure = 0.0
SC.view_settings.gamma = 1.0

# 世界：柔和环境补光（透明背景不显示颜色，只参与照亮）
world = bpy.data.worlds.new('World')
world.use_nodes = True
bg = world.node_tree.nodes.get('Background')
if bg:
    bg.inputs[0].default_value = (0.94, 0.97, 0.95, 1)
    bg.inputs[1].default_value = 0.42
SC.world = world

cam_data = bpy.data.cameras.new('cam')
cam_data.type = 'ORTHO'
CAM = bpy.data.objects.new('cam', cam_data)
SC.collection.objects.link(CAM)
SC.camera = CAM


def make_area(name, energy, size, color=(1, 1, 1)):
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = energy
    ld.size = size
    ld.color = color
    ob = bpy.data.objects.new(name, ld)
    SC.collection.objects.link(ob)
    return ob


KEY = make_area('key', 620, 5.0, (1.0, 0.98, 0.95))
FILL = make_area('fill', 210, 6.0, (0.92, 0.97, 1.0))
RIM = make_area('rim', 190, 3.5, (1.0, 1.0, 1.0))


def aim(ob, target):
    ob.rotation_euler = (target[0] - ob.location.x, target[1] - ob.location.y, target[2] - ob.location.z)
    # 用方向向量对齐 -Z 轴
    from mathutils import Vector
    d = Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


def render_icon(ox, cx, cz, ortho_w, W, H, fname):
    CAM.location = (cx + ox, -9.0, cz)
    CAM.rotation_euler = (PI / 2, 0, 0)
    cam_data.ortho_scale = ortho_w
    tgt = (cx + ox, -0.1, cz)
    KEY.location = (cx + ox - 2.6, -4.6, cz + 3.4)
    aim(KEY, tgt)
    FILL.location = (cx + ox + 3.0, -4.0, cz + 0.4)
    aim(FILL, tgt)
    RIM.location = (cx + ox + 1.2, 2.6, cz + 2.2)
    aim(RIM, tgt)
    SC.render.resolution_x = W
    SC.render.resolution_y = H
    SC.render.resolution_percentage = 100
    SC.render.filepath = os.path.join(OUT, fname)
    bpy.ops.render.render(write_still=True)
    print('RENDERED', fname)


# ------------------------------------------------------------------ 通用零件
CREAM = '#FFF8EA'
EYE = '#3B2F2A'
SKIN = '#FFE1C2'
CHEEK = '#FF9E9E'
HAIR = '#4A3B31'


def mk_disk(ox, color):
    cylinder(ox, 0.98, 0.30, (0, 0, 0), mat(color), bevel=0.10, name='disk')


def sprout(ox, leaf_color, stem_color, droop=False, at=(0, 0)):
    """小芽：茎 + 两片尖叶。droop=True 时叶子向下耷拉（遗忘）。"""
    m_leaf = mat(leaf_color)
    m_stem = mat(stem_color)
    x0, z0 = at
    if not droop:
        # 茎
        sphere(ox, 1.0, (x0, -0.20, z0 + 0.02), m_stem, scale=(0.06, 0.075, 0.25), name='stem')
        # 左叶、右叶（V 形朝上张开）
        poly_shape(ox, leaf_pts(0.36, 0.19), (x0 - 0.27, -0.235, z0 + 0.13), m_leaf,
                   extrude=0.06, bevel=0.055, rot=(PI / 2, 0, math.radians(45)), name='leafL')
        poly_shape(ox, leaf_pts(0.38, 0.20), (x0 + 0.28, -0.24, z0 + 0.31), m_leaf,
                   extrude=0.06, bevel=0.055, rot=(PI / 2, 0, math.radians(-44)), name='leafR')
        # 土堆 / 小底座
        sphere(ox, 0.30, (x0, -0.17, z0 - 0.31), m_stem, scale=(1.18, 0.5, 0.36), name='soil')
    else:
        # 耷拉的枯芽：茎向右歪，叶子向下垂
        sphere(ox, 1.0, (x0 + 0.06, -0.20, z0 - 0.02), m_stem, scale=(0.06, 0.075, 0.24),
               rot=(0, math.radians(24), 0), name='stem')
        poly_shape(ox, leaf_pts(0.33, 0.185), (x0 - 0.21, -0.235, z0 + 0.02), m_leaf,
                   extrude=0.06, bevel=0.06, rot=(PI / 2, 0, math.radians(-64)), name='leafL')
        poly_shape(ox, leaf_pts(0.33, 0.185), (x0 + 0.36, -0.24, z0 - 0.10), m_leaf,
                   extrude=0.06, bevel=0.06, rot=(PI / 2, 0, math.radians(62)), name='leafR')
        sphere(ox, 0.30, (x0, -0.17, z0 - 0.33), m_stem, scale=(1.18, 0.5, 0.36), name='soil')


# ------------------------------------------------------------------ 1. 学习进度：已学习 / 遗忘
def icon_study_learned(ox):
    mk_disk(ox, '#43B27A')
    sprout(ox, '#9BEEB5', '#145438')
    # 点点（学习有收获）
    for (dx, dz, r) in ((0.58, 0.52, 0.06), (0.70, 0.36, 0.038), (-0.64, 0.48, 0.045)):
        sphere(ox, r, (dx, -0.17, dz), mat(CREAM), scale=(1, 0.5, 1), name='spark')
    return dict(cx=0, cz=0.0, ortho=2.16, W=320, H=320, file='study-learned.png')


def icon_study_forgot(ox):
    mk_disk(ox, '#B47D52')
    sprout(ox, '#FFF0D6', '#6B4429', droop=True)
    # 打瞌睡的 z z（奶白，棕色底上对比清楚；一眼看出「忘了」）
    m = mat(CREAM)
    text_obj(ox, 'z', 0.42, (0.36, -0.22, 0.50), m, extrude=0.035, bevel=0.014, font=FONT_LATIN, name='z1')
    text_obj(ox, 'z', 0.30, (0.64, -0.22, 0.74), m, extrude=0.035, bevel=0.014, font=FONT_LATIN, name='z2')
    return dict(cx=0, cz=0.0, ortho=2.16, W=320, H=320, file='study-forgot.png')


# ------------------------------------------------------------------ 2. 重要程度（圆形 clay 徽章 + 文字，1-5）
PRIORITY = [
    (1, '可忽略', '忽略', '#7C8A85', '#3F4B46'),
    (2, '次要', '次要', '#1FA6A6', '#0E5E5E'),
    (3, '一般', '一般', '#4A72DD', '#26459B'),
    (4, '重要', '重要', '#F28A2E', '#9A4E0A'),
    (5, '核心', '核心', '#C24AA8', '#7A2868'),
]


def icon_priority(ox, level, words, sign_words, color, deep):
    """圆形 clay 底板 + 奶白文字（不画小人 / 牌子；圆形统一）。
    描边 = 内外轮廓都描：同一字形在周围 8 个方向垫一层细深色字，奶白字在前。
    字体比原来缩小一档并改用常规字重，给字内空白（如「重」「要」「核」里的横竖缝隙）留出位置，内轮廓看得清。"""
    mk_disk(ox, color)
    fs = 0.64 if len(sign_words) <= 2 else 0.50
    m_dark = mat(deep)
    d = 0.042
    for k in range(8):
        ang = k * PI / 4
        text_obj(ox, sign_words, fs, (math.cos(ang) * d, -0.190, -0.01 + math.sin(ang) * d), m_dark,
                 extrude=0.04, bevel=0.012, font=FONT_CN_REG, name='priorityOutline%d' % k)
    text_obj(ox, sign_words, fs, (0.0, -0.212, -0.01), mat(CREAM),
             extrude=0.055, bevel=0.014, font=FONT_CN_REG, name='priorityText')
    return dict(cx=0, cz=0.0, ortho=2.12, W=320, H=320, file='priority-%d.png' % level)


# ------------------------------------------------------------------ 3. 通用图示标签（圆形 clay 徽章）
def icon_tag_hot(ox):
    mk_disk(ox, '#E64A4F')
    m_flame = mat('#FFE7A8')
    m_inner = mat('#FFC24D')
    poly_shape(ox, flame_pts(), (0, -0.20, 0.0), m_flame, extrude=0.06, bevel=0.05,
               name='flame', smooth_curve=True)
    inner = [(x * 0.52, z * 0.5 - 0.10) for (x, z) in flame_pts()]
    poly_shape(ox, inner, (0, -0.275, 0.0), m_inner, extrude=0.035, bevel=0.03,
               name='flameInner', smooth_curve=True)
    return dict(cx=0, cz=0.0, ortho=2.16, W=320, H=320, file='tag-hot.png')


def icon_tag_warn(ox):
    mk_disk(ox, '#F2C43C')
    # 3D 感叹号（胶囊 + 圆点），奶白
    m = mat(CREAM)
    sphere(ox, 0.155, (0, -0.235, 0.16), m, scale=(0.82, 0.62, 2.05), name='bangBar')
    sphere(ox, 0.155, (0, -0.235, -0.34), m, scale=(0.95, 0.62, 0.95), name='bangDot')
    return dict(cx=0, cz=0.0, ortho=2.16, W=320, H=320, file='tag-warn.png')


def icon_tag_ask(ox):
    mk_disk(ox, '#7A5FD8')
    text_obj(ox, '?', 0.98, (0.01, -0.20, -0.02), mat(CREAM), extrude=0.07, bevel=0.02,
             font=FONT_LATIN, name='qmark')
    return dict(cx=0, cz=0.0, ortho=2.16, W=320, H=320, file='tag-ask.png')


def icon_tag_idea(ox):
    mk_disk(ox, '#92C43A')
    m = mat(CREAM)
    m_base = mat('#A2957F')
    # 灯泡球体（略扁）
    sphere(ox, 0.345, (0, -0.20, 0.13), m, scale=(1.0, 0.82, 1.02), name='bulb')
    # 灯座（明显在球体下方，深一档）
    cylinder(ox, 0.155, 0.19, (0, -0.19, -0.30), m_base, bevel=0.05, segs=4, name='base')
    cylinder(ox, 0.095, 0.09, (0, -0.19, -0.43), m_base, bevel=0.035, segs=4, name='baseTip')
    # 小光芒（放射短线）
    for (dx, dz, ang) in ((-0.47, 0.49, -44), (0.47, 0.49, 44), (0.0, 0.63, 0), (-0.64, 0.10, -82), (0.64, 0.10, 82)):
        sphere(ox, 0.055, (dx, -0.19, dz), m, scale=(0.85, 0.55, 2.1),
               rot=(0, math.radians(ang), 0), name='ray')
    return dict(cx=0, cz=0.0, ortho=2.16, W=320, H=320, file='tag-idea.png')


def icon_tag_star(ox):
    mk_disk(ox, '#3AA9E0')
    poly_shape(ox, star_pts(0.60, 0.27, 5), (0, -0.20, 0.01), mat(CREAM), extrude=0.06, bevel=0.045,
               name='star')
    return dict(cx=0, cz=0.0, ortho=2.16, W=320, H=320, file='tag-star.png')


# ------------------------------------------------------------------ 全部图标（排成一排保留在 .blend 里）
SPECS = [
    ('study-learned', icon_study_learned),
    ('study-forgot', icon_study_forgot),
]
for _lv, _w, _sw, _c, _d in PRIORITY:
    SPECS.append(('priority-%d' % _lv, (lambda lv=_lv, w=_w, sw=_sw, c=_c, d=_d: (lambda ox: icon_priority(ox, lv, w, sw, c, d)))()))
SPECS += [
    ('tag-hot', icon_tag_hot),
    ('tag-warn', icon_tag_warn),
    ('tag-ask', icon_tag_ask),
    ('tag-idea', icon_tag_idea),
    ('tag-star', icon_tag_star),
]

# ================================================================== 4. 软件界面通用 UI 图标（与图示标签同款 soft-clay 圆形徽章）
UI_CREAM = CREAM


def ui_info(fname):
    return dict(cx=0, cz=0.0, ortho=2.16, W=320, H=320, file=fname)


def u_box(ox, cx, cz, w, h, ang=0, m=None, y=-0.220, bevel=None, name='u'):
    return rounded_box(ox, (w, 0.10, h), (cx, y, cz), m or mat(UI_CREAM),
                       bevel=(min(w, h) * 0.32 if bevel is None else bevel), segs=5,
                       rot=(0, math.radians(ang), 0), name=name)


def u_disc(ox, cx, cz, r, m=None, y=-0.225, name='ud'):
    return cylinder(ox, r, 0.10, (cx, y, cz), m or mat(UI_CREAM),
                    bevel=min(r * 0.32, 0.04), segs=4, name=name)


def u_poly(ox, pts, m=None, y=-0.220, extrude=0.05, bevel=0.035, smooth=False, name='up'):
    return poly_shape(ox, pts, (0, y, 0), m or mat(UI_CREAM), extrude=extrude,
                      bevel=bevel, smooth_curve=smooth, name=name)


def u_ring(ox, cx, cz, r, tube, m=None, y=-0.225, n=28, zr=1.0, name='ur'):
    mm = m or mat(UI_CREAM)
    for i in range(n):
        a = 2 * PI * i / n
        sphere(ox, tube, (cx + math.cos(a) * r, y, cz + math.sin(a) * r * zr), mm,
               scale=(1.0, 0.72, 1.0), segs=16, rings=10, name=name)


def u_arc(ox, r, a0, a1, tube, m=None, y=-0.225, n=26, name='ua'):
    mm = m or mat(UI_CREAM)
    for i in range(n):
        a = math.radians(a0 + (a1 - a0) * i / (n - 1))
        sphere(ox, tube, (math.cos(a) * r, y, math.sin(a) * r), mm,
               scale=(1.0, 0.72, 1.0), segs=16, rings=10, name=name)


def ui_back(ox):
    col = '#5C7B8F'
    mk_disk(ox, col)
    u_box(ox, 0.10, 0, 0.62, 0.22)
    u_poly(ox, [(-0.62, 0), (-0.02, 0.39), (-0.02, -0.39)])
    return ui_info('ui-back.png')


def ui_forward(ox):
    col = '#5C7B8F'
    mk_disk(ox, col)
    u_box(ox, -0.10, 0, 0.62, 0.22)
    u_poly(ox, [(0.62, 0), (0.02, 0.39), (0.02, -0.39)])
    return ui_info('ui-forward.png')


def ui_search(ox):
    col = '#3F9BD9'
    mk_disk(ox, col)
    u_ring(ox, -0.10, 0.10, 0.33, 0.115)
    u_box(ox, 0.30, -0.30, 0.50, 0.20, ang=45)
    return ui_info('ui-search.png')


def ui_folder_build(ox, fname, plus=False):
    col = '#E8A33A'
    mk_disk(ox, col)
    u_box(ox, -0.26, 0.30, 0.42, 0.22, name='tab')
    u_box(ox, 0.0, -0.08, 1.02, 0.68, bevel=0.17, name='body')
    if plus:
        u_disc(ox, 0.42, -0.42, 0.28, m=mat(col), y=-0.290)
        u_box(ox, 0.42, -0.42, 0.34, 0.11, y=-0.325, bevel=0.04)
        u_box(ox, 0.42, -0.42, 0.11, 0.34, y=-0.325, bevel=0.04)
    return ui_info(fname)


def ui_folder(ox):
    return ui_folder_build(ox, 'ui-folder.png')


def ui_folder_plus(ox):
    return ui_folder_build(ox, 'ui-folder-plus.png', plus=True)


def ui_home(ox):
    col = '#E8A33A'
    mk_disk(ox, col)
    u_poly(ox, [(-0.66, 0.10), (-0.02, 0.62), (0.62, 0.10)])
    u_box(ox, 0, -0.20, 0.78, 0.60, bevel=0.09)
    u_box(ox, 0, -0.30, 0.22, 0.34, m=mat(col), y=-0.290, bevel=0.07)
    return ui_info('ui-home.png')


def ui_tag(ox):
    col = '#2BA6A0'
    mk_disk(ox, col)
    u_poly(ox, [(-0.58, 0.40), (0.12, 0.40), (0.60, 0.0), (0.12, -0.40), (-0.58, -0.40)],
           bevel=0.06)
    u_disc(ox, 0.22, 0.0, 0.105, m=mat(col), y=-0.300)
    return ui_info('ui-tag.png')


def ui_refresh(ox):
    col = '#2BA6A0'
    mk_disk(ox, col)
    r = 0.42
    u_arc(ox, r, -205, 35, 0.092, n=27)
    # 箭头在右上缺口处（顺时针方向）
    a = math.radians(40)
    px, pz = math.cos(a) * r, math.sin(a) * r
    tx, tz = math.sin(a), -math.cos(a)
    nx, nz = math.cos(a), math.sin(a)
    tip = (px + tx * 0.30, pz + tz * 0.30)
    b1 = (px - tx * 0.06 + nx * 0.22, pz - tz * 0.06 + nz * 0.22)
    b2 = (px - tx * 0.06 - nx * 0.22, pz - tz * 0.06 - nz * 0.22)
    u_poly(ox, [tip, b1, b2], name='head')
    return ui_info('ui-refresh.png')


def ui_gear(ox):
    col = '#74848F'
    mk_disk(ox, col)
    u_disc(ox, 0, 0, 0.40)
    for k in range(8):
        ang = k * PI / 4
        u_box(ox, math.cos(ang) * 0.50, math.sin(ang) * 0.50, 0.24, 0.20,
              ang=-math.degrees(ang), bevel=0.06, name='tooth')
    u_disc(ox, 0, 0, 0.165, m=mat(col), y=-0.300)
    return ui_info('ui-gear.png')


def ui_pin(ox):
    col = '#D9695C'
    mk_disk(ox, col)
    u_poly(ox, [(-0.24, -0.02), (0.24, -0.02), (0.0, -0.62)])
    u_box(ox, 0, 0.04, 0.44, 0.14, bevel=0.05)
    u_disc(ox, 0, 0.27, 0.27)
    u_disc(ox, 0, 0.31, 0.085, m=mat(col), y=-0.300)
    return ui_info('ui-pin.png')


def ui_pencil(ox):
    col = '#4B7FE0'
    mk_disk(ox, col)
    ang = -45
    u_box(ox, 0.05, 0.05, 0.62, 0.24, ang=ang)
    u_poly(ox, [(-0.56, -0.56), (-0.16, -0.26), (-0.26, -0.16)])
    u_box(ox, 0.31, 0.31, 0.13, 0.25, ang=ang, m=mat(col), y=-0.295, bevel=0.03)
    return ui_info('ui-pencil.png')


def ui_swap(ox):
    col = '#7C6CD8'
    mk_disk(ox, col)
    u_box(ox, -0.06, 0.22, 0.68, 0.20, bevel=0.07)
    u_poly(ox, [(0.28, 0.48), (0.28, -0.04), (0.62, 0.22)])
    u_box(ox, 0.06, -0.22, 0.68, 0.20, bevel=0.07)
    u_poly(ox, [(-0.28, -0.48), (-0.28, 0.04), (-0.62, -0.22)])
    return ui_info('ui-swap.png')


def ui_download(ox):
    col = '#2F9F8F'
    mk_disk(ox, col)
    u_box(ox, 0, 0.10, 0.22, 0.58, bevel=0.07)
    u_poly(ox, [(-0.34, -0.08), (0.34, -0.08), (0, -0.48)])
    u_box(ox, 0, -0.54, 0.92, 0.16, bevel=0.07)
    u_box(ox, -0.42, -0.32, 0.16, 0.36, bevel=0.07)
    u_box(ox, 0.42, -0.32, 0.16, 0.36, bevel=0.07)
    return ui_info('ui-download.png')


def ui_trash(ox):
    col = '#D9534F'
    mk_disk(ox, col)
    u_box(ox, 0, 0.62, 0.32, 0.14, bevel=0.05)
    u_box(ox, 0, 0.48, 0.86, 0.16, bevel=0.07)
    u_poly(ox, [(-0.38, 0.36), (0.38, 0.36), (0.31, -0.52), (-0.31, -0.52)], bevel=0.05)
    u_box(ox, -0.13, -0.08, 0.09, 0.48, m=mat(col), y=-0.300, bevel=0.03)
    u_box(ox, 0.13, -0.08, 0.09, 0.48, m=mat(col), y=-0.300, bevel=0.03)
    return ui_info('ui-trash.png')


def ui_close(ox):
    col = '#8C9A94'
    mk_disk(ox, col)
    u_box(ox, 0, 0, 0.78, 0.22, ang=45)
    u_box(ox, 0, 0, 0.78, 0.22, ang=-45)
    return ui_info('ui-close.png')


def ui_copy(ox):
    col = '#7D6AD8'
    mk_disk(ox, col)
    u_box(ox, 0.14, 0.10, 0.58, 0.72, m=mat('#F1DFC4'), bevel=0.09, y=-0.225)
    u_box(ox, -0.10, -0.08, 0.58, 0.72, bevel=0.09)
    u_box(ox, -0.10, 0.10, 0.34, 0.07, m=mat(col), y=-0.295, bevel=0.025)
    u_box(ox, -0.10, -0.07, 0.34, 0.07, m=mat(col), y=-0.295, bevel=0.025)
    u_box(ox, -0.10, -0.24, 0.24, 0.07, m=mat(col), y=-0.295, bevel=0.025)
    return ui_info('ui-copy.png')


def ui_link(ox):
    col = '#4B7FE0'
    mk_disk(ox, col)
    u_ring(ox, -0.16, 0.15, 0.26, 0.085, n=24)
    u_ring(ox, 0.16, -0.15, 0.26, 0.085, n=24)
    return ui_info('ui-link.png')


def ui_external(ox):
    col = '#3FA37A'
    mk_disk(ox, col)
    u_box(ox, -0.46, -0.14, 0.15, 0.58, bevel=0.06)
    u_box(ox, 0, -0.44, 0.80, 0.15, bevel=0.06)
    u_box(ox, 0.35, -0.30, 0.15, 0.30, bevel=0.06)
    u_box(ox, 0.15, 0.15, 0.56, 0.18, ang=-45, bevel=0.06)
    u_poly(ox, [(0.62, 0.62), (0.20, 0.54), (0.54, 0.20)])
    return ui_info('ui-external.png')


def ui_eye(ox):
    col = '#3DA8D8'
    mk_disk(ox, col)
    pts = []
    for i in range(21):
        t = i / 20
        x = -0.64 + 1.28 * t
        z = 0.38 * (math.sin(PI * t) ** 0.85)
        pts.append((x, z))
    for i in range(20, -1, -1):
        t = i / 20
        x = -0.64 + 1.28 * t
        z = -0.38 * (math.sin(PI * t) ** 0.85)
        pts.append((x, z))
    u_poly(ox, pts, bevel=0.04)
    u_disc(ox, 0, 0, 0.25, m=mat(col), y=-0.285)
    u_disc(ox, 0, 0, 0.10, y=-0.335)
    return ui_info('ui-eye.png')


def ui_play(ox):
    col = '#43B37A'
    mk_disk(ox, col)
    u_poly(ox, [(-0.34, 0.52), (-0.34, -0.52), (0.56, 0)])
    return ui_info('ui-play.png')


def ui_pause(ox):
    col = '#43B37A'
    mk_disk(ox, col)
    u_box(ox, -0.22, 0, 0.26, 0.84, bevel=0.08)
    u_box(ox, 0.22, 0, 0.26, 0.84, bevel=0.08)
    return ui_info('ui-pause.png')


def ui_image(ox):
    col = '#E27C6A'
    mk_disk(ox, col)
    u_box(ox, 0, 0, 1.04, 0.84, bevel=0.16, y=-0.215)
    u_box(ox, 0, -0.02, 0.82, 0.60, m=mat(col), y=-0.275, bevel=0.11)
    u_poly(ox, [(-0.36, -0.32), (-0.10, 0.08), (0.10, -0.32)], y=-0.305, bevel=0.025)
    u_poly(ox, [(0.00, -0.32), (0.24, -0.05), (0.46, -0.32)], y=-0.305, bevel=0.025)
    u_disc(ox, 0.26, 0.18, 0.075, y=-0.305)
    return ui_info('ui-image.png')


def ui_video(ox):
    col = '#7D6AD8'
    mk_disk(ox, col)
    u_box(ox, 0, 0, 1.04, 0.76, bevel=0.15)
    u_poly(ox, [(-0.17, 0.28), (-0.17, -0.28), (0.30, 0)], m=mat(col), y=-0.300, bevel=0.03)
    return ui_info('ui-video.png')


def ui_audio(ox):
    col = '#D977B0'
    mk_disk(ox, col)
    u_poly(ox, [(x - 0.30, z - 0.34) for (x, z) in ellipse_pts(0.21, 0.155, 20, -0.3)], bevel=0.04)
    u_poly(ox, [(x + 0.22, z - 0.26) for (x, z) in ellipse_pts(0.21, 0.155, 20, -0.3)], bevel=0.04)
    u_box(ox, -0.13, 0.10, 0.12, 0.80, bevel=0.05)
    u_box(ox, 0.39, 0.16, 0.12, 0.76, bevel=0.05)
    u_box(ox, 0.13, 0.51, 0.64, 0.15, ang=-6, bevel=0.06)
    return ui_info('ui-audio.png')


def ui_page_build(ox, color, fname):
    mk_disk(ox, color)
    u_poly(ox, [(-0.38, 0.50), (0.12, 0.50), (0.38, 0.22), (0.38, -0.50), (-0.38, -0.50)], bevel=0.055)
    u_poly(ox, [(0.12, 0.50), (0.12, 0.22), (0.38, 0.22)], m=mat(color), y=-0.275, bevel=0.02)
    for z, w in ((0.06, 0.44), (-0.10, 0.44), (-0.26, 0.30)):
        u_box(ox, -0.02, z, w, 0.075, m=mat(color), y=-0.300, bevel=0.03)
    return ui_info(fname)


def ui_doc(ox):
    return ui_page_build(ox, '#6F879B', 'ui-doc.png')


def ui_md(ox):
    return ui_page_build(ox, '#2F9E8F', 'ui-md.png')


def ui_txt(ox):
    return ui_page_build(ox, '#3D8FD0', 'ui-txt.png')


def ui_pdf(ox):
    return ui_page_build(ox, '#D4504C', 'ui-pdf.png')


def ui_word(ox):
    return ui_page_build(ox, '#4B7FE0', 'ui-word.png')


def ui_package(ox):
    col = '#E8A33A'
    mk_disk(ox, col)
    u_box(ox, 0, 0.34, 0.98, 0.20, bevel=0.08)
    u_box(ox, 0, -0.14, 0.82, 0.62, bevel=0.11)
    u_box(ox, 0, -0.04, 0.16, 0.96, m=mat(col), y=-0.300, bevel=0.03)
    u_box(ox, 0, -0.02, 0.82, 0.16, m=mat(col), y=-0.300, bevel=0.03)
    return ui_info('ui-package.png')


def ui_globe(ox):
    col = '#3D9FD8'
    mk_disk(ox, col)
    u_disc(ox, 0, 0, 0.48)
    u_poly(ox, [(x - 0.14, z + 0.15) for (x, z) in ellipse_pts(0.20, 0.15, 18, 0.3)],
           m=mat(col), y=-0.300, bevel=0.03)
    u_poly(ox, [(x + 0.17, z - 0.12) for (x, z) in ellipse_pts(0.19, 0.16, 18, -0.4)],
           m=mat(col), y=-0.300, bevel=0.03)
    u_disc(ox, 0.12, 0.28, 0.08, m=mat(col), y=-0.300)
    return ui_info('ui-globe.png')


def ui_target(ox):
    col = '#E2645C'
    mk_disk(ox, col)
    u_ring(ox, 0, 0, 0.42, 0.095, n=30)
    for (dx, dz, w, h) in ((0, 0.60, 0.14, 0.20), (0, -0.60, 0.14, 0.20), (-0.60, 0, 0.20, 0.14), (0.60, 0, 0.20, 0.14)):
        u_box(ox, dx, dz, w, h, bevel=0.05)
    u_disc(ox, 0, 0, 0.13)
    return ui_info('ui-target.png')


def ui_sparkle(ox):
    col = '#C959A8'
    mk_disk(ox, col)
    u_poly(ox, star_pts(0.60, 0.20, 4), bevel=0.04)
    return ui_info('ui-sparkle.png')


def ui_volume(ox):
    col = '#2F9F8F'
    mk_disk(ox, col)
    u_poly(ox, [(-0.62, 0.16), (-0.34, 0.16), (0.00, 0.46), (0.00, -0.46), (-0.34, -0.16), (-0.62, -0.16)], bevel=0.05)
    u_arc(ox, 0.25, -48, 48, 0.062, n=18)
    u_arc(ox, 0.44, -48, 48, 0.062, n=22)
    return ui_info('ui-volume.png')


def ui_mute(ox):
    col = '#C76A62'
    mk_disk(ox, col)
    u_poly(ox, [(-0.62, 0.16), (-0.34, 0.16), (0.00, 0.46), (0.00, -0.46), (-0.34, -0.16), (-0.62, -0.16)], bevel=0.05)
    u_box(ox, 0.34, 0.0, 0.42, 0.15, ang=45, bevel=0.05)
    u_box(ox, 0.34, 0.0, 0.42, 0.15, ang=-45, bevel=0.05)
    return ui_info('ui-mute.png')


def ui_expand(ox):
    col = '#4B7FE0'
    mk_disk(ox, col)
    for sx in (-1, 1):
        for sz in (-1, 1):
            u_box(ox, sx * 0.33, sz * 0.50, 0.34, 0.15, bevel=0.05)
            u_box(ox, sx * 0.50, sz * 0.33, 0.15, 0.34, bevel=0.05)
    return ui_info('ui-expand.png')


def ui_plus(ox):
    col = '#4FAE8E'
    mk_disk(ox, col)
    u_box(ox, 0, 0, 0.66, 0.22, bevel=0.08)
    u_box(ox, 0, 0, 0.22, 0.66, bevel=0.08)
    return ui_info('ui-plus.png')


def ui_bookmark(ox):
    col = '#E2645C'
    mk_disk(ox, col)
    u_poly(ox, [(-0.32, 0.56), (0.32, 0.56), (0.32, -0.60), (0, -0.32), (-0.32, -0.60)], bevel=0.05)
    return ui_info('ui-bookmark.png')


def ui_check(ox):
    col = '#4FAE8E'
    mk_disk(ox, col)
    u_box(ox, -0.29, -0.13, 0.24, 0.46, ang=45, bevel=0.08)
    u_box(ox, 0.15, 0.00, 0.24, 0.86, ang=-45, bevel=0.08)
    return ui_info('ui-check.png')


def ui_clock(ox):
    col = '#5B7FD6'
    mk_disk(ox, col)
    u_ring(ox, 0, 0, 0.44, 0.085, n=30)
    u_box(ox, 0, 0.14, 0.13, 0.46, bevel=0.05)
    u_box(ox, 0.14, -0.04, 0.34, 0.13, bevel=0.05)
    u_disc(ox, 0, -0.02, 0.115, y=-0.300)
    return ui_info('ui-clock.png')


def ui_save(ox):
    col = '#4886DC'
    mk_disk(ox, col)
    u_box(ox, 0, 0, 0.88, 0.88, bevel=0.13, name='body')
    u_box(ox, 0, 0.25, 0.42, 0.26, m=mat(col), y=-0.300, bevel=0.04)
    u_box(ox, 0, -0.23, 0.56, 0.34, m=mat(col), y=-0.300, bevel=0.05)
    return ui_info('ui-save.png')


def ui_network(ox):
    col = '#7C5CDB'
    mk_disk(ox, col)
    # 三个节点 + 连线：左上、右上、下方
    u_box(ox, 0.02, 0.26, 0.62, 0.095, ang=0, bevel=0.04, y=-0.285)
    u_box(ox, -0.15, -0.10, 0.56, 0.095, ang=-58, bevel=0.04, y=-0.285)
    u_box(ox, 0.21, -0.08, 0.56, 0.095, ang=56, bevel=0.04, y=-0.285)
    u_disc(ox, -0.36, 0.28, 0.155, y=-0.310)
    u_disc(ox, 0.38, 0.28, 0.155, y=-0.310)
    u_disc(ox, 0.0, -0.40, 0.17, y=-0.310)
    return ui_info('ui-network.png')


def ui_book(ox):
    col = '#D98A1F'
    mk_disk(ox, col)
    u_poly(ox, [(-0.62, 0.40), (-0.06, 0.50), (-0.06, -0.34), (-0.62, -0.44)], bevel=0.05)
    u_poly(ox, [(0.62, 0.40), (0.06, 0.50), (0.06, -0.34), (0.62, -0.44)], bevel=0.05)
    u_box(ox, 0, 0.04, 0.08, 0.86, m=mat(col), y=-0.305, bevel=0.03)
    return ui_info('ui-book.png')


def ui_list(ox):
    col = '#2BA6A0'
    mk_disk(ox, col)
    for dz in (0.34, 0.0, -0.34):
        u_disc(ox, -0.44, dz, 0.085, m=mat(col), y=-0.305)
        u_box(ox, 0.10, dz, 0.74, 0.14, bevel=0.05)
    return ui_info('ui-list.png')


def ui_camera(ox):
    col = '#E2645C'
    mk_disk(ox, col)
    u_box(ox, -0.16, 0.32, 0.34, 0.18, bevel=0.05, name='bump')
    u_box(ox, 0, -0.06, 0.96, 0.62, bevel=0.14, name='body')
    u_disc(ox, 0.02, -0.06, 0.255, m=mat(col), y=-0.300)
    u_disc(ox, 0.02, -0.06, 0.125, y=-0.325)
    u_disc(ox, 0.34, 0.20, 0.062, m=mat(col), y=-0.300)
    return ui_info('ui-camera.png')


def ui_window(ox):
    col = '#4E86D9'
    mk_disk(ox, col)
    u_box(ox, 0, 0, 0.96, 0.80, bevel=0.13, name='frame')
    u_box(ox, 0, -0.09, 0.78, 0.48, m=mat(col), y=-0.300, bevel=0.07)
    for dx in (-0.30, -0.14, 0.02):
        u_disc(ox, dx, 0.275, 0.055, m=mat(col), y=-0.300)
    return ui_info('ui-window.png')


def ui_warn(ox):
    col = '#E8A33A'
    mk_disk(ox, col)
    u_poly(ox, [(0.0, 0.56), (-0.60, -0.42), (0.58, -0.42)], bevel=0.09, smooth=False)
    u_box(ox, 0.0, -0.04, 0.145, 0.34, m=mat(col), y=-0.310, bevel=0.06)
    u_disc(ox, 0.0, -0.31, 0.092, m=mat(col), y=-0.310)
    return ui_info('ui-warn.png')


def ui_arrow_up(ox):
    col = '#5C7B8F'
    mk_disk(ox, col)
    u_box(ox, 0, -0.14, 0.24, 0.62, bevel=0.08)
    u_poly(ox, [(0, 0.62), (-0.42, 0.04), (0.42, 0.04)], bevel=0.06)
    return ui_info('ui-arrow-up.png')


def ui_arrow_down(ox):
    col = '#5C7B8F'
    mk_disk(ox, col)
    u_box(ox, 0, 0.14, 0.24, 0.62, bevel=0.08)
    u_poly(ox, [(0, -0.62), (0.42, -0.04), (-0.42, -0.04)], bevel=0.06)
    return ui_info('ui-arrow-down.png')



def ui_fold(ox):
    # 折叠按钮（节点展开时）：淡薄荷小圆底 + 深绿细横杠（减号），轻盈简洁
    base = '#9FD1B2'
    ink = '#3F8F63'
    mk_disk(ox, base)
    u_box(ox, 0, 0, 0.50, 0.15, m=mat(ink), bevel=0.07, name='minus')
    return ui_info('ui-fold.png')


def ui_unfold(ox):
    # 展开按钮（节点折叠时）：淡薄荷小圆底 + 深绿细十字（加号），轻盈简洁
    base = '#9FD1B2'
    ink = '#3F8F63'
    mk_disk(ox, base)
    u_box(ox, 0, 0, 0.50, 0.15, m=mat(ink), bevel=0.07, name='plus-h')
    u_box(ox, 0, 0, 0.15, 0.50, m=mat(ink), bevel=0.07, name='plus-v')
    return ui_info('ui-unfold.png')


def ui_chevron_left(ox):
    # 边缘面板收起 / 展开：极简圆头折线 ‹（无底盘），安静优雅
    ink = mat('#4E8F6D')
    u_box(ox, 0.16, 0.21, 0.62, 0.17, ang=45, m=ink, bevel=0.08, name='arm-top')
    u_box(ox, 0.16, -0.21, 0.62, 0.17, ang=-45, m=ink, bevel=0.08, name='arm-bottom')
    return ui_info('ui-chevron-left.png')


def ui_chevron_right(ox):
    # 边缘面板收起 / 展开：极简圆头折线 ›（无底盘），安静优雅
    ink = mat('#4E8F6D')
    u_box(ox, -0.16, 0.21, 0.62, 0.17, ang=-45, m=ink, bevel=0.08, name='arm-top')
    u_box(ox, -0.16, -0.21, 0.62, 0.17, ang=45, m=ink, bevel=0.08, name='arm-bottom')
    return ui_info('ui-chevron-right.png')


UI_ICONS = [
    ('ui-back', ui_back), ('ui-forward', ui_forward), ('ui-search', ui_search),
    ('ui-folder', ui_folder), ('ui-folder-plus', ui_folder_plus), ('ui-home', ui_home),
    ('ui-tag', ui_tag), ('ui-refresh', ui_refresh), ('ui-gear', ui_gear),
    ('ui-pin', ui_pin), ('ui-pencil', ui_pencil), ('ui-swap', ui_swap),
    ('ui-download', ui_download), ('ui-trash', ui_trash), ('ui-close', ui_close),
    ('ui-copy', ui_copy), ('ui-link', ui_link), ('ui-external', ui_external),
    ('ui-eye', ui_eye), ('ui-play', ui_play), ('ui-pause', ui_pause),
    ('ui-image', ui_image), ('ui-video', ui_video), ('ui-audio', ui_audio),
    ('ui-doc', ui_doc), ('ui-md', ui_md), ('ui-txt', ui_txt), ('ui-pdf', ui_pdf),
    ('ui-word', ui_word), ('ui-package', ui_package), ('ui-globe', ui_globe),
    ('ui-target', ui_target), ('ui-sparkle', ui_sparkle), ('ui-bookmark', ui_bookmark), ('ui-plus', ui_plus),
    ('ui-volume', ui_volume), ('ui-mute', ui_mute), ('ui-expand', ui_expand),
    ('ui-check', ui_check), ('ui-clock', ui_clock), ('ui-save', ui_save), ('ui-network', ui_network),
    ('ui-book', ui_book), ('ui-list', ui_list), ('ui-camera', ui_camera), ('ui-window', ui_window),
    ('ui-warn', ui_warn), ('ui-arrow-up', ui_arrow_up), ('ui-arrow-down', ui_arrow_down),
    ('ui-fold', ui_fold), ('ui-unfold', ui_unfold),
    ('ui-chevron-left', ui_chevron_left), ('ui-chevron-right', ui_chevron_right),
]


SPECS += UI_ICONS

OFF_STEP = 5.2
for i, (key, builder) in enumerate(SPECS):
    ox = i * OFF_STEP
    info = builder(ox)
    render_icon(ox, info['cx'], info['cz'], info['ortho'], info['W'], info['H'], info['file'])

# 保存可编辑源文件
bpy.ops.wm.save_as_mainfile(filepath=BLEND_OUT)
print('SAVED BLEND', BLEND_OUT)
