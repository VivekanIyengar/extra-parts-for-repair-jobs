# Makes the picture of the broken sensor with Blender (pip package "bpy" 5.3.1, Python 3.13).
# Everything in it is built here. No photo or other people's work is used.
#   python render_broken.py OUT.png [width] [samples]        lengths are in centimetres
import math, os, random, sys
from array import array
import bpy
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree

out = os.path.abspath(sys.argv[1])
width = int(sys.argv[2]) if len(sys.argv) > 2 else 2400
samples = int(sys.argv[3]) if len(sys.argv) > 3 else 256
random.seed(11)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
col = scene.collection

# ---------- materials ----------
class Mat:
    def __init__(s, name, **kw):
        s.m = bpy.data.materials.new(name); s.m.use_nodes = True
        s.t = s.m.node_tree; s.b = next(n for n in s.t.nodes if n.type == 'BSDF_PRINCIPLED')
        s.co = s.t.nodes.new('ShaderNodeTexCoord')
        for k, v in kw.items(): s.b.inputs[k.replace('_', ' ')].default_value = v
    def link(s, a, b): s.t.links.new(a, b)
    def mapped(s, scale=(1, 1, 1), rot=0):
        n = s.t.nodes.new('ShaderNodeMapping'); n.inputs['Scale'].default_value = scale
        n.inputs['Rotation'].default_value = (0, 0, rot)
        s.link(s.co.outputs['Object'], n.inputs['Vector']); return n.outputs['Vector']
    def noise(s, scale, detail=8, rough=.6, vec=None, dist=0):
        n = s.t.nodes.new('ShaderNodeTexNoise')
        for k, v in (('Scale', scale), ('Detail', detail), ('Roughness', rough), ('Distortion', dist)): n.inputs[k].default_value = v
        s.link(vec or s.co.outputs['Object'], n.inputs['Vector'])
        return next(o for o in n.outputs if o.type == 'VALUE')
    def ramp(s, src, *stops):
        n = s.t.nodes.new('ShaderNodeValToRGB'); e = n.color_ramp.elements
        while len(e) < len(stops): e.new(.5)
        for el, (p, c) in zip(e, stops): el.position = p; el.color = (c, c, c, 1) if isinstance(c, (int, float)) else (*c, 1)
        s.link(src, n.inputs[0]); return n.outputs['Color']
    def mix(s, fac, a, b, blend='MIX'):
        n = s.t.nodes.new('ShaderNodeMix'); n.data_type = 'RGBA'; n.blend_type = blend
        I = [i for i in n.inputs if i.type == 'RGBA']
        F = next(i for i in n.inputs if i.type == 'VALUE')
        if isinstance(fac, (int, float)): F.default_value = fac
        else: s.link(fac, F)
        for i, v in zip(I, (a, b)):
            if isinstance(v, tuple): i.default_value = (*v, 1)
            else: s.link(v, i)
        return next(o for o in n.outputs if o.type == 'RGBA')
    def bump(s, src, dist, strength=1, after=None):
        n = s.t.nodes.new('ShaderNodeBump'); n.inputs['Distance'].default_value = dist; n.inputs['Strength'].default_value = strength
        s.link(src, n.inputs['Height'])
        if after: s.link(after, n.inputs['Normal'])
        return n.outputs['Normal']
    def to(s, **kw):
        for k, v in kw.items(): s.link(v, s.b.inputs[k.replace('_', ' ')])
        return s.m

def dirty(name, base, rough, metal=0, grime=(.15, .105, .068), amount=.52, bump=.02):
    """A used surface: dust and brake dirt in patches, fine scratches, uneven shine."""
    m = Mat(name, Metallic=metal)
    patch = m.ramp(m.noise(.55, 10, .68, dist=.4), (amount - .11, 0), (amount + .1, 1))
    fine = m.ramp(m.noise(9, 6, .75), (.42, 0), (.7, 1))
    dust = m.mix(m.ramp(m.noise(4.5, 8, .72), (.5, 0), (.75, .7)), patch, (1, 1, 1))
    dirt = m.mix(.5, dust, m.mix(1.0, dust, fine, 'MULTIPLY'))
    tone = m.mix(m.noise(2.2), tuple(c * .8 for c in base), tuple(min(1, c * 1.2) for c in base))
    scr = m.ramp(m.noise(3, 4, .6, m.mapped((1, 24, 1), .5)), (.62, 0), (.7, 1))
    b = m.bump(m.noise(30, 4, .7), .01, .5); b = m.bump(dirt, bump, .8, b); b = m.bump(scr, -.006, .5, b)
    met = m.ramp(dirt, (0, metal), (1, 0))
    return m.to(Base_Color=m.mix(dirt, tone, grime), Roughness=m.ramp(dirt, (0, rough), (1, .92)), Metallic=met, Normal=b)

plastic = dirty('plastic', (.018, .019, .021), .42, amount=.53)
plastic2 = dirty('plastic2', (.03, .033, .036), .38, amount=.55)
jacket = dirty('jacket', (.012, .012, .013), .5, amount=.53, bump=.012)
rubber = Mat('rubber', Base_Color=(.012, .012, .012, 1), Roughness=.6).m
steel = dirty('steel', (.52, .53, .54), .3, 1, (.16, .085, .045), .54, .012)
brass = dirty('brass', (.62, .42, .17), .3, 1, (.1, .065, .035), .56, .01)
inside = Mat('inside', Base_Color=(.006, .006, .006, 1), Roughness=.8).m
blue = Mat('blue', Base_Color=(.02, .11, .36, 1), Roughness=.38).m
white = dirty('white', (.72, .69, .62), .42, amount=.6, grime=(.3, .24, .17), bump=.003)
copper = Mat('copper', Base_Color=(.85, .40, .22, 1), Metallic=1, Roughness=.27).m

m = Mat('bench', Metallic=.9)
long = m.noise(1.1, 8, .7, m.mapped((.25, 9, 1), .06))
stain = m.ramp(m.noise(.09, 9, .62, dist=.6), (.46, 0), (.62, 1))
scr = m.ramp(m.noise(.8, 5, .6, m.mapped((.35, 16, 1), .8)), (.66, 0), (.7, 1))
scr2 = m.ramp(m.noise(.7, 5, .6, m.mapped((.3, 15, 1), -.5)), (.67, 0), (.7, 1))
base = m.mix(stain, m.mix(long, (.17, .175, .18), (.36, .365, .37)), (.045, .036, .03))
bench = m.to(Base_Color=m.mix(scr, base, (.55, .55, .55)), Roughness=m.mix(stain, m.ramp(long, (.3, .3), (.7, .52)), (.62, .62, .62)),
             Normal=m.bump(scr2, -.01, .6, m.bump(long, .012, .5)))

m = Mat('rag', Roughness=.95, Sheen_Weight=.35, Sheen_Roughness=.5)
def threads(rot):
    w = m.t.nodes.new('ShaderNodeTexWave'); w.inputs['Scale'].default_value = 8; w.inputs['Distortion'].default_value = .5
    w.inputs['Detail Scale'].default_value = 2; m.link(m.mapped((1, 1, 1), rot), w.inputs['Vector'])
    return next(o for o in w.outputs if o.type == 'VALUE')
weave = m.mix(.5, threads(0), threads(math.pi / 2))
oil = m.ramp(m.noise(.13, 9, .66, dist=.8), (.52, 0), (.66, 1)); worn = m.noise(.3, 6, .6)
red = m.mix(worn, (.3, .02, .016), (.5, .055, .038))
red = m.mix(.45, red, m.mix(1.0, red, weave, 'MULTIPLY'))
rag_mat = m.to(Base_Color=m.mix(oil, red, (.05, .017, .013)), Normal=m.bump(m.noise(14, 4, .7), .03, .4, m.bump(weave, .035, .9)))

# ---------- building ----------
def mesh(name, verts, faces, mat, smooth=True):
    me = bpy.data.meshes.new(name); me.from_pydata(verts, [], faces); me.update()
    o = bpy.data.objects.new(name, me); col.objects.link(o); me.materials.append(mat)
    for p in me.polygons: p.use_smooth = smooth
    return o
def bevel(o, w, seg=4):
    b = o.modifiers.new('b', 'BEVEL'); b.width = w; b.segments = seg; b.limit_method = 'ANGLE'; b.angle_limit = math.radians(40)
    o.modifiers.new('n', 'WEIGHTED_NORMAL'); return o
def box(name, x0, x1, y0, y1, z0, z1, mat, r=.12):
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    return bevel(mesh(name, v, f, mat), r)
def outline(name, pts, z0, z1, mat, r=.1):
    n = len(pts); v = [(x, y, z0) for x, y in pts] + [(x, y, z1) for x, y in pts]
    f = [tuple(reversed(range(n))), tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return bevel(mesh(name, v, f, mat), r)
def lathe(name, prof, mat, axis='Y', at=(0, 0, 0), seg=96):
    """prof: (distance along the axis, radius)"""
    v, f = [], []
    for a, r in prof:
        for k in range(seg):
            t = 2 * math.pi * k / seg; c, s = r * math.cos(t), r * math.sin(t)
            p = (c, a, s) if axis == 'Y' else (c, s, a)
            v.append(tuple(p[i] + at[i] for i in range(3)))
    for i in range(len(prof) - 1):
        for k in range(seg):
            q = (i * seg + k, i * seg + (k + 1) % seg, (i + 1) * seg + (k + 1) % seg, (i + 1) * seg + k)
            f.append(q if axis == 'Z' else tuple(reversed(q)))
    return bevel(mesh(name, v, f, mat), .035, 3)
def tube(name, pts, r, mat, close=True):
    c = bpy.data.curves.new(name, 'CURVE'); c.dimensions = '3D'; c.bevel_depth = r; c.bevel_resolution = 10; c.resolution_u = 16; c.use_fill_caps = close
    s = c.splines.new('NURBS'); s.points.add(len(pts) - 1); s.use_endpoint_u = True; s.order_u = 4
    for p, q in zip(s.points, pts): p.co = (*q, 1)
    o = bpy.data.objects.new(name, c); col.objects.link(o); c.materials.append(mat); return o
def place(objs, x, y, z, rot, tilt=(0, 0)):
    M = Matrix.Translation((x, y, z)) @ Matrix.Rotation(rot, 4, 'Z') @ Matrix.Rotation(tilt[0], 4, 'X') @ Matrix.Rotation(tilt[1], 4, 'Y')
    for o in objs: o.matrix_world = M
    return M

# ---------- bench and rag ----------
mesh('bench', [(-60, -60, 0), (60, -60, 0), (60, 60, 0), (-60, 60, 0)], [(0, 1, 2, 3)], bench)
NX, NY, W, H = 150, 110, 27, 20
v = []
for j in range(NY + 1):
    for i in range(NX + 1):
        x, y = W * (i / NX - .5), H * (j / NY - .5)
        q = Vector((x * .14, y * .14, 3.7))
        v.append((x, y, .55 + .5 * noise.noise(q) + .25 * noise.noise(q * 2.7)))
f = [(a, a + 1, a + NX + 2, a + NX + 1) for j in range(NY) for i in range(NX) for a in [j * (NX + 1) + i]]
rag = mesh('rag', v, f, rag_mat)
floor = bpy.data.objects['bench']; floor.modifiers.new('c', 'COLLISION')
floor.collision.thickness_outer = .05; floor.collision.cloth_friction = 25
c = rag.modifiers.new('cloth', 'CLOTH'); s = c.settings
s.quality = 6; s.mass = .25; s.tension_stiffness = s.compression_stiffness = 25; s.shear_stiffness = 8; s.bending_stiffness = .6; s.air_damping = 2
s.shrink_min = -float(os.environ.get('GROW', '.14'))
c.collision_settings.distance_min = .06; c.collision_settings.use_self_collision = True; c.collision_settings.self_distance_min = .06
scene.gravity = (0, 0, -25)
FR = 45; c.point_cache.frame_start = 1; c.point_cache.frame_end = FR; scene.frame_end = FR
CACHE = os.environ.get('CLOTH')  # a file to keep the cloth in, so a second run is quick
if CACHE and os.path.exists(CACHE):
    rag.modifiers.clear(); rag.data.vertices.foreach_set('co', array('f', open(CACHE, 'rb').read())); rag.data.update()
else:
    for k in range(1, FR + 1): scene.frame_set(k)
dg = bpy.context.evaluated_depsgraph_get()
flat = bpy.data.meshes.new_from_object(rag.evaluated_get(dg)); rag.modifiers.clear(); rag.data = flat
if CACHE and not os.path.exists(CACHE):
    a = array('f', [0]) * (3 * len(flat.vertices)); flat.vertices.foreach_get('co', a); open(CACHE, 'wb').write(a.tobytes())
for p in flat.polygons: p.use_smooth = True
R = Matrix.Translation((1.2, -.6, 0)) @ Matrix.Rotation(math.radians(-11), 4, 'Z')
flat.transform(R)
tree = BVHTree.FromPolygons([w.co for w in flat.vertices], [p.vertices for p in flat.polygons])
rag.modifiers.new('s', 'SOLIDIFY').thickness = .07; rag.modifiers.new('ss', 'SUBSURF').render_levels = 1
def ground(x, y, r=.5):
    """The highest cloth near this place."""
    best = 0
    for a in range(9):
        d = r if a else 0; hit = tree.ray_cast(Vector((x + d * math.cos(a * math.pi / 4), y + d * math.sin(a * math.pi / 4), 30)), Vector((0, 0, -1)))[0]
        if hit: best = max(best, hit.z)
    return best
print('cloth height', max(w.co.z for w in flat.vertices))

# ---------- the sensor ----------
RT = .82
tip = lathe('tip', [(0, 0), (0, RT), (.75, RT), (.75, RT - .1), (1.02, RT - .1), (1.02, RT), (3.1, RT), (3.1, RT - .12), (3.32, RT - .16), (3.32, 0)], steel)
oring = lathe('oring', [(.77 + .11 + .11 * -math.cos(t * math.pi / 8), RT - .07 + .11 * math.sin(t * math.pi / 8)) for t in range(9)], rubber)
face = lathe('face', [(3.325, 0), (3.325, .42), (3.36, .4), (3.36, 0)], plastic)
pts = [(-1.15, -1.15), (-1.15, 0)] + [(2.25 + 1.0 * math.cos(t), -.575 + .575 * math.sin(t)) for t in [math.pi / 2 - math.pi * k / 20 for k in range(21)]]
fl = outline('flange', pts, -.82, .62, plastic, .13)
hole = lathe('hole', [(-1.0, .52), (.8, .52)], inside, 'Z', (2.2, -.575, 0)); hole.modifiers.clear()
cut = lathe('cut', [(-2, 0), (-2, .5), (2, .5), (2, 0)], inside, 'Z', (2.2, -.575, 0)); cut.modifiers.clear(); cut.hide_render = True
bpy.data.objects.remove(hole)
bo = fl.modifiers.new('hole', 'BOOLEAN'); bo.object = cut; bo.operation = 'DIFFERENCE'; bo.solver = 'EXACT'
fl.modifiers.move(len(fl.modifiers) - 1, 0)
bush = lathe('bush', [(-.86, .33), (.68, .33), (.7, .36), (.7, .5), (.66, .52), (-.86, .52), (-.86, .33)], brass, 'Z', (2.2, -.575, 0))
back = box('back', -.85, .85, -2.75, -1.1, -.72, .6, plastic, .3)
rib = [box('rib', -.6 + .42 * i, -.48 + .42 * i, -2.5, -1.4, .52, .68, plastic, .04) for i in range(4)]
boot = lathe('boot', [(-4.0, .34), (-3.9, .42), (-3.7, .42), (-3.65, .36), (-3.5, .36), (-3.45, .46), (-3.25, .46), (-3.2, .4), (-3.05, .4), (-3.0, .55), (-2.6, .6), (-2.6, .2)], rubber)
SX, SY, SR = -4.0, 2.7, math.radians(-29)
sensor = [tip, oring, face, fl, cut, bush, back, boot] + rib
M1 = place(sensor, SX, SY, ground(SX, SY, 1.4) + .72, SR, (math.radians(2.5), math.radians(-2)))

# ---------- the plug ----------
shell = box('shell', -1.05, 1.05, -1.5, 1.35, -.62, .62, plastic2, .2)
front = box('front', -.92, .92, 1.2, 2.0, -.5, .5, plastic, .12)
mouth = box('mouth', -.7, .7, 1.7, 2.03, -.3, .3, inside, .05)
latch = box('latch', -.38, .38, -.7, 1.25, .66, .86, plastic, .07); lift = box('lift', -.38, .38, -.95, -.5, .6, 1.06, plastic, .08)
sides = [box('grip', s * 1.05 - .06, s * 1.05 + .06, -1.1 + .32 * i, -.94 + .32 * i, -.45, .45, plastic2, .04) for s in (-1, 1) for i in range(5)]
neck = lathe('neck', [(-2.35, .33), (-2.25, .42), (-1.9, .46), (-1.45, .5), (-1.45, .1)], rubber)
PX, PY, PR = 4.75, 3.1, math.radians(-16)
M2 = place([shell, front, mouth, latch, lift, neck] + sides, PX, PY, ground(PX, PY, 1.2) + .58, PR, (math.radians(-2), math.radians(3)))

# ---------- the cable, torn ----------
RC = .29
def lay(points, first):
    """Lets the cable lie on the cloth, starting at a given height."""
    fine = []
    for k in range(len(points) - 1):
        for u in (0, .25, .5, .75):
            a, b, c, d = (points[min(max(k + q, 0), len(points) - 1)] for q in (-1, 0, 1, 2))  # a smooth curve through the points
            fine.append(tuple(.5 * (2 * b[i] + (c[i] - a[i]) * u + (2 * a[i] - 5 * b[i] + 4 * c[i] - d[i]) * u * u + (3 * b[i] - a[i] - 3 * c[i] + d[i]) * u ** 3) for i in (0, 1)))
    fine.append(points[-1]); z = [ground(x, y, .3) + RC - .03 for x, y in fine]
    z = [sum(z[max(0, i - 2):i + 3]) / len(z[max(0, i - 2):i + 3]) for i in range(len(z))]
    for i in range(5): z[i] = first + (z[i] - first) * (i / 5) ** 1.5
    return [(x, y, h) for (x, y), h in zip(fine, z)]
def torn(end, before):
    """Ragged jacket, two wires, loose copper strands."""
    e, d = Vector(end), (Vector(end) - Vector(before)); d.z *= .3; d.normalize(); side = Vector((-d.y, d.x, 0)); up = Vector((0, 0, 1))
    n = 40; v, f = [], []
    for ring in range(4):
        for k in range(n):
            t = 2 * math.pi * k / n; rr = (RC + .012, RC + .015, RC + .02, RC - .02)[ring]
            jag = (abs((k * 5 / n * 2) % 2 - 1) * .32 + random.uniform(-.05, .1)); a = (-.35, -.1, jag * .75, jag)[ring]
            v.append(tuple(e + d * a + (side * math.cos(t) + up * math.sin(t)) * rr))
    for r_ in range(3):
        for k in range(n): f.append((r_ * n + k, r_ * n + (k + 1) % n, (r_ + 1) * n + (k + 1) % n, (r_ + 1) * n + k))
    j = mesh('jag', v, f, jacket); j.modifiers.new('s', 'SOLIDIFY').thickness = .05
    for sgn, mat, L in ((1, white, 1.15), (-1, blue, 1.55)):
        p = [e - d * .5 + side * .1 * sgn, e + d * .15 + side * .12 * sgn, e + d * L * .5 + side * .28 * sgn + up * .12, e + d * L + side * (.55 + .12 * random.random()) * sgn + up * .05]
        p[-1].z = max(p[-1].z, ground(p[-1].x, p[-1].y, .15) + .13); p[-2].z = max(p[-2].z, ground(p[-2].x, p[-2].y, .15) + .13)
        tube('wire', p, .115, mat); w = (p[-1] - p[-2]).normalized(); q = w.cross(up).normalized(); u2 = q.cross(w)
        for _ in range(19):
            a = random.uniform(0, 6.283); r0 = .075 * math.sqrt(random.random()); o0 = (q * math.cos(a) + u2 * math.sin(a))
            sp = random.uniform(.05, .34); ln = random.uniform(.35, .7); s0 = p[-1] - w * .06 + o0 * r0
            ps = [s0, s0 + w * ln * .4 + o0 * sp * .2, s0 + w * ln * .75 + o0 * sp * .6 + side * random.uniform(-.06, .06), s0 + w * ln + o0 * sp + side * random.uniform(-.1, .1)]
            for g_ in ps: g_.z = max(g_.z, ground(g_.x, g_.y, .02) + .02)
            tube('strand', ps, .0135, copper)
s1 = M1 @ Vector((0, -3.7, 0)); s2 = M1 @ Vector((0, -4.8, 0))
c1 = lay([s1[:2], s2[:2], (-6.95, -2.9), (-6.6, -4.6), (-5.0, -5.5), (-3.2, -5.3), (-1.5, -4.75)], s1.z)
k1 = M2 @ Vector((0, -2.1, 0)); k2 = M2 @ Vector((0, -3.3, 0))
c2 = lay([k1[:2], k2[:2], (2.9, -1.1), (2.75, -2.4), (2.75, -3.75)], k1.z)
for n, c_ in (('cable1', c1), ('cable2', c2)): tube(n, c_, RC, jacket); torn(c_[-1], c_[-3])

# ---------- a bolt and grit, for scale ----------
nx, ny = 7.3, -3.9; nz = 0
hexa = outline('bolt', [(.62 * math.cos(a * math.pi / 3), .62 * math.sin(a * math.pi / 3)) for a in range(6)], 0, .42, steel, .05)
shank = lathe('shank', [(.42, .3)] + [(.42 + .055 * i, .3 if i % 2 else .345) for i in range(1, 32)] + [(2.2, .26), (2.2, 0)], steel, 'Z'); shank.modifiers.clear()
MB = Matrix.Translation((nx, ny, ground(nx, ny, .8) + .5)) @ Matrix.Rotation(math.radians(38), 4, 'Z') @ Matrix.Rotation(math.radians(97), 4, 'X')
for o in (hexa, shank): o.matrix_world = MB
for _ in range(110):
    x, y, r = random.gauss(-.5, 5.5), random.gauss(-1, 4), random.uniform(.1, .2) ** 2 * 1.1; g0 = tree.ray_cast(Vector((x, y, 30)), Vector((0, 0, -1)))[0]
    vs = [tuple(Vector((x, y, (g0.z if g0 else 0) + r * .5)) + Vector([random.uniform(.5, 1) * r * s_ for s_ in (a, b, c_)])) for a in (-1, 1) for b in (-1, 1) for c_ in (-1, 1)]
    mesh('grit', vs, [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)], rubber, False)

# ---------- light and camera ----------
def area(loc, aim, size, power, color):
    l = bpy.data.lights.new('a', 'AREA'); l.shape = 'RECTANGLE'; l.size, l.size_y = size; l.energy = power; l.color = color
    o = bpy.data.objects.new('a', l); col.objects.link(o); o.location = loc
    o.rotation_euler = (Vector(aim) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
area((-34, 26, 30), (0, 0, 0), (16, 14), 34000, (.86, .93, 1))      # a window
area((22, 10, 46), (2, 0, 0), (50, 3), 15000, (1, .87, .68))       # a workshop tube
w = bpy.data.worlds.new('w'); scene.world = w; w.use_nodes = True
bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND'); bg.inputs[0].default_value = (.5, .55, .62, 1); bg.inputs[1].default_value = .12
cam = bpy.data.cameras.new('c'); co = bpy.data.objects.new('c', cam); col.objects.link(co); scene.camera = co
loc, aim = Vector((1.6, -17, 24)), Vector((.3, -.9, .6)); co.location = loc
co.rotation_euler = ((aim - loc).to_track_quat('-Z', 'Y').to_matrix() @ Matrix.Rotation(math.radians(-3), 3, 'Z')).to_euler()
cam.lens = 52; cam.clip_end = 500
cam.dof.use_dof = True; cam.dof.focus_distance = (Vector((-.5, -2.5, .8)) - loc).length; cam.dof.aperture_fstop = .09
scene.render.engine = 'CYCLES'; cy = scene.cycles; cy.device = 'CPU'; cy.samples = samples; cy.use_denoising = True; cy.max_bounces = 6; cy.sample_clamp_indirect = 8
scene.render.resolution_x, scene.render.resolution_y = width, width * 3 // 4
scene.render.image_settings.file_format = 'PNG'; scene.render.filepath = out
scene.view_settings.look = 'AgX - Medium High Contrast'
scene.view_settings.exposure = float(os.environ.get('EV', '0'))
bpy.ops.render.render(write_still=True)
