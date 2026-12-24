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

OFF_STEP = 5.2
for i, (key, builder) in enumerate(SPECS):
    ox = i * OFF_STEP
    info = builder(ox)
    render_icon(ox, info['cx'], info['cz'], info['ortho'], info['W'], info['H'], info['file'])

# 保存可编辑源文件
bpy.ops.wm.save_as_mainfile(filepath=BLEND_OUT)
print('SAVED BLEND', BLEND_OUT)
