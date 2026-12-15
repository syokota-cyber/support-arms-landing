"""Local motion study, not fabrication geometry. Run with Blender -b -P tools/blender/build_motion_arm.py.
Blender mm inputs: X outward, Y depth, Z up. Export metres, glTF Y up.
Wall face x=-79. Ceiling mount z=610. See docs/360-motion-review.md.
"""
import bpy, math
from pathlib import Path
from mathutils import Vector
bpy.ops.wm.read_factory_settings(use_empty=True)
out = Path(__file__).resolve().parents[2]/'assets/motion/arm.glb'
def material(name, color, metal=.7, rough=.32):
    m=bpy.data.materials.new(name);m.use_nodes=True
    n=m.node_tree.nodes.get('Principled BSDF')
    n.inputs['Base Color'].default_value=(*color,1)
    n.inputs['Metallic'].default_value=metal
    n.inputs['Roughness'].default_value=rough
    return m
steel=material('Satin steel',(.51,.56,.62))
bright=material('Machined edge',(.75,.79,.83),.82,.22)
dark=material('Graphite',(.08,.11,.15),.68)
black=material('Sleeve',(.013,.019,.03),.08,.43)
def node(name,parent=None,pos=(0,0,0)):
    o=bpy.data.objects.new(name,None);bpy.context.collection.objects.link(o)
    o.parent=parent;o.location=Vector(pos)*.001
    return o
def finish(o,parent,pos,m,bevel):
    o.parent=parent;o.location=Vector(pos)*.001;o.data.materials.append(m)
    if bevel:
        b=o.modifiers.new('Rounded edges','BEVEL');b.width=bevel*.001;b.segments=3;b.harden_normals=True
        o.modifiers.new('Machined normals','WEIGHTED_NORMAL')
    return o
def box(g,xyz,dims,m=steel,b=2):
    bpy.ops.mesh.primitive_cube_add(size=1)
    o=bpy.context.object;o.dimensions=Vector(dims)*.001
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    return finish(o,g,xyz,m,b)
def cyl(g,pos,r,length,axis='Y',m=steel,segments=40,b=1):
    bpy.ops.mesh.primitive_cylinder_add(vertices=segments,radius=r*.001,depth=length*.001)
    o=bpy.context.object
    for p in o.data.polygons:p.use_smooth=len(p.vertices)==4 and segments>8
    o.rotation_euler={'Y':(math.pi/2,0,0),'X':(0,math.pi/2,0),'Z':(0,0,0)}[axis]
    return finish(o,g,pos,m,b)
def bolt(g,pos,axis='Y',r=7):
    cyl(g,pos,r*1.26,3,axis,dark,24,.4)
    cyl(g,pos,r,10,axis,bright,6,.5)
wall=node('Wall')
box(wall,(-74,0,0),(10,120,162))
for s in (-1,1):
    box(wall,(-27,0,s*75),(102,120,10))
    for q in (-1,1):bolt(wall,(-66,45*q,s*45),'X')
    cyl(wall,(0,0,s*63),22,14,'Z',dark)
    bolt(wall,(0,0,s*82),'Z',11)
cyl(wall,(0,0,0),13,156,'Z',bright)
sw=node('Shoulder')
cyl(sw,(0,0,0),55,78)
upper=node('Upper',sw)
upper.rotation_euler.y=math.atan2(398,688)
L=math.hypot(398,688)
box(upper,(L/2,0,0),(L-42,44,46))
for x in (67,L-78):
    box(upper,(x,0,0),(96,48,50),bright)
    for dx in (-24,24):
        for s in (-1,1):bolt(upper,(x+dx,s*25,0))
ceiling=node('Ceiling')
box(ceiling,(0,0,604),(180,180,12))
for i in (-65,65):
    for j in (-65,65):bolt(ceiling,(i,j,596),'Z',9)
# Fixed post and separate vertical-axis joint (manual pp. 9, 16).
box(ceiling,(0,0,394),(56,56,408))
for s in (-1,1):
    bolt(ceiling,(0,s*29,560))
    bolt(ceiling,(s*29,0,560),'X')
    bolt(ceiling,(0,s*29,202))
cyl(ceiling,(0,0,185),26,10,'Z',bright)
# The joint origin also anchors the viewer's yaw callout.
swivel=node('CeilingSwivel',ceiling,(0,0,125))
box(swivel,(0,0,0),(54,54,110),steel,3)
box(swivel,(0,0,-67),(36,36,36),bright)
for s in (-1,1):
    for x,z in ((-14,42),(14,42),(0,-8),(0,-38)):
        bolt(swivel,(x,s*28,z),'Y',6)
el=node('Elbow')
cyl(el,(0,0,0),54,68)
for g in (el,sw):
    for s in (-1,1):
        for y,r,w,m in [(40,49,7,bright),(44,35,4,dark),(48,31,7,steel),(53,18,5,bright)]:
            cyl(g,(0,s*y,0),r,w,'Y',m)
        bolt(g,(0,s*57,0),'Y',10)
fore=node('Outer',el)
box(fore,(351,0,0),(650,45,45))
box(fore,(75,0,0),(104,51,51),bright)
for s in (-1,1):
    for x in (69,105,625):bolt(fore,(x,25*s,0))
box(fore,(651,0,0),(66,53,53),steel)
box(fore,(685,0,0),(8,46,46),dark,1)
cyl(fore,(626,0,38),11,26,'Z',dark)
box(fore,(649,0,53),(64,15,12),black,4)
inner=node('Inner',fore,(716,0,0))
box(inner,(-171,0,0),(334,32,32),bright,1.5)
cyl(inner,(-18,0,0),21,37,'X',dark)
cyl(inner,(4,0,0),13,24,'X',bright)
bpy.ops.mesh.primitive_uv_sphere_add(segments=32,ring_count=16,radius=.022)
finish(bpy.context.object,inner,(20,0,0),bright,0)
end=node('Tip',inner,(20,0,0))
box(end,(22,0,0),(30,46,45),dark)
box(end,(26,30,-28),(14,87,17),steel).rotation_euler.x=-.75
bolt(end,(35,0,0),'X')
nozzle=node('Mouth',end,(26,112,-104))
# Hollow collar along local X. No opaque end cap.
for x,r,depth,m in [(0,81,118,steel),(58,84,7,bright),(-57,83,6,bright)]:
    bpy.ops.mesh.primitive_cylinder_add(vertices=64,radius=r*.001,depth=depth*.001,end_fill_type='NOTHING')
    o=bpy.context.object;o.rotation_euler.y=math.pi/2
    for face in o.data.polygons:face.use_smooth=True
    finish(o,nozzle,(x,0,0),m,0)
    o.modifiers.new('Wall thickness','SOLIDIFY').thickness=.003
bpy.ops.export_scene.gltf(filepath=str(out),export_format='GLB',export_apply=True,export_yup=True,export_animations=False)
