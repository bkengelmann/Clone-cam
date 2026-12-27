"""Doppel logo, rendered in Blender (Cycles).
Run: /path/to/python-with-bpy tools/logo_scene.py OUT.png [samples]
Three identical peg figures in a row, one in each riso ink (pink, blue, yellow),
standing on off-white paper stock: the same person, three times.
"""
import bpy, math, sys

out = sys.argv[1] if len(sys.argv) > 1 else '/tmp/doppel.png'
samples = int(sys.argv[2]) if len(sys.argv) > 2 else 128

def lin(c): return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
def hexc(h, a=1.0):
    h = h.lstrip('#'); return tuple(lin(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (a,)

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = samples
sc.cycles.use_denoising = True; sc.cycles.use_adaptive_sampling = True
sc.view_settings.view_transform = 'Standard'
sc.render.resolution_x = 1024; sc.render.resolution_y = 1024
sc.render.image_settings.file_format = 'PNG'
w = bpy.data.worlds.new('W'); sc.world = w; w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = hexc('#f3ede0')
w.node_tree.nodes['Background'].inputs[1].default_value = 0.12

def mat(name, col, rough=0.55, sheen=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = hexc(col); b.inputs['Roughness'].default_value = rough
    if 'Coat Weight' in b.inputs: b.inputs['Coat Weight'].default_value = 0.15
    return m

# paper sweep: floor curving up into a back wall
bpy.ops.mesh.primitive_plane_add(size=1)
sweep = bpy.context.object
import bmesh
me = sweep.data; bm = bmesh.new()
verts = []
N = 24
prof = []
for i in range(N + 1):
    t = i / N
    if t < 0.5: prof.append((-6 + 12 * t * 2 * 0.6, 0.0))  # floor y from -6 to 1.2
    else:
        a = (t - 0.5) * 2 * (math.pi / 2)
        prof.append((1.2 + 2.5 * math.sin(a), 2.5 * (1 - math.cos(a))))
prof.append((3.7, 16.0))
rows = []
for (y, z) in prof:
    rows.append([bm.verts.new((x, y, z)) for x in (-30, 30)])
for i in range(len(rows) - 1):
    bm.faces.new((rows[i][0], rows[i][1], rows[i + 1][1], rows[i + 1][0]))
bm.to_mesh(me); bm.free()
for p in me.polygons: p.use_smooth = True
sweep.data.materials.append(mat('Paper', '#e8dfcc', 0.95))

def bust_outline():
    """Head-and-shoulders outline, as a closed list of (x, z) points."""
    hc, r, nx = 1.62, 0.5, 0.24
    yneck = hc - math.sqrt(r * r - nx * nx)
    left = [(-1.15, 0.0), (-1.15, 0.3), (-1.09, 0.58), (-0.94, 0.78), (-0.7, 0.9), (-0.45, 0.96), (-0.3, 1.0), (-nx, 1.06)]
    a0 = math.atan2(yneck - hc, -nx); a1 = math.atan2(yneck - hc, nx) - 2 * math.pi
    arc = [(r * math.cos(a0 + (a1 - a0) * i / 48), hc + r * math.sin(a0 + (a1 - a0) * i / 48)) for i in range(49)]
    right = [(-x, z) for (x, z) in reversed(left)]
    return left + arc + right

def acrylic(name, col):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; b = nt.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = hexc(col); b.inputs['Roughness'].default_value = 0.22
    b.inputs['Transmission Weight'].default_value = 0.72; b.inputs['IOR'].default_value = 1.45
    out = nt.nodes['Material Output']
    lp = nt.nodes.new('ShaderNodeLightPath'); tr = nt.nodes.new('ShaderNodeBsdfTransparent')
    c = hexc(col); tr.inputs['Color'].default_value = tuple(0.25 + 0.75 * v for v in c[:3]) + (1,)
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(lp.outputs['Is Shadow Ray'], mix.inputs[0])
    nt.links.new(b.outputs[0], mix.inputs[1]); nt.links.new(tr.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs['Surface'])
    return m

def bust(x, y, col, name):
    cu = bpy.data.curves.new(name, 'CURVE'); cu.dimensions = '2D'; cu.fill_mode = 'BOTH'
    cu.extrude = 0.05; cu.bevel_depth = 0.012; cu.bevel_resolution = 3
    sp = cu.splines.new('POLY'); pts = bust_outline(); sp.points.add(len(pts) - 1)
    for i, (px, pz) in enumerate(pts): sp.points[i].co = (px, pz, 0, 1)
    sp.use_cyclic_u = True
    ob = bpy.data.objects.new(name, cu); bpy.context.collection.objects.link(ob)
    ob.rotation_euler = (math.radians(90), 0, 0); ob.location = (x, y, 0.0)
    cu.materials.append(acrylic(name + 'M', col))
    return ob

# the same silhouette three times, slightly out of register, like a riso print in three inks
bust(-0.7, -0.45, '#ff48b0', 'Pink')
bust(0.0, 0.0, '#0078bf', 'Blue')
bust(0.7, 0.45, '#ffd83d', 'Yellow')

# soft key light from upper left, fill from right
bpy.ops.object.light_add(type='AREA', location=(-4.5, -4.0, 6.5))
k = bpy.context.object; k.data.energy = 520; k.data.size = 5
k.rotation_euler = (math.radians(42), 0, math.radians(-48))
bpy.ops.object.light_add(type='AREA', location=(5.0, -3.0, 3.0))
f = bpy.context.object; f.data.energy = 90; f.data.size = 6
f.rotation_euler = (math.radians(65), 0, math.radians(58))

bpy.ops.object.camera_add(location=(-0.9, -10.0, 2.3))
cam = bpy.context.object; sc.camera = cam
cam.data.lens = 78
import mathutils
tgt = mathutils.Vector((0.05, 0.0, 1.0))
d = tgt - cam.location; cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
sc.render.filepath = out
bpy.ops.render.render(write_still=True)
print('wrote', out)
