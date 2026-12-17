import * as T from '../../assets/motion/three.js';

const V=(...args)=>new T.Vector3(...args);
const rad=n=>n*Math.PI/180;
export async function createScene(stage,pin,onOrbit){
  const renderer=new T.WebGLRenderer({alpha:true,antialias:true,powerPreference:'low-power'});
  const canvas=renderer.domElement;
  canvas.tabIndex=0;
  canvas.setAttribute('aria-label','可動モデル。矢印キーで視点を回転、プラス・マイナスで拡大縮小');
  const scene=new T.Scene(), camera=new T.OrthographicCamera(-1,1,1,-1,.01,50);
  const env=new T.RoomEnvironment(), pmrem=new T.PMREMGenerator(renderer);
  scene.environment=pmrem.fromScene(env,.04).texture;
  env.dispose();pmrem.dispose();
  scene.environmentIntensity=.67;
  const key=new T.DirectionalLight(0xffffff,1.7);
  key.position.set(2,5,4);
  scene.add(key,new T.HemisphereLight(0xeef6ff,0xbac4d3,1.1));
  const model=(await new T.GLTFLoader().loadAsync(new URL('../../assets/motion/arm.glb?v=20261215-swivel',import.meta.url).href)).scene;
  scene.add(model);
  const get=name=>model.getObjectByName(name);
  const wall=get('Wall'),ceiling=get('Ceiling'),swivel=get('CeilingSwivel'),
        shoulder=get('Shoulder'),elbow=get('Elbow'),
        outer=get('Outer'),inner=get('Inner'),tip=get('Tip'),mouth=get('Mouth');
  // Soften the room lights on the sleeve and both rolled edges only.
  // The source materials are also used by the arm and its joints.
  mouth.traverse(part=>{
    if(!part.isMesh)return;
    const satin=part.material.clone();
    satin.roughness=.8;
    satin.metalness=.68;
    satin.envMap=scene.environment;
    satin.envMapIntensity=.46;
    part.material=satin;
  });
  // The ceiling post is fixed. Rotate the arm about the vertical joint below it.
  const pivot=new T.Group(),pipe=new T.Group();
  const swivelOrigin=swivel.position.clone();
  model.add(pivot,pipe);pivot.add(shoulder,swivel,elbow);
  swivel.position.set(0,0,0);
  const rubber=new T.MeshStandardMaterial({color:0x28323d,metalness:.12,roughness:.54,side:T.DoubleSide});
  const bandMaterial=new T.MeshStandardMaterial({color:0xb7c4cf,roughness:.29,metalness:.82,side:T.DoubleSide});
  // One duct support on each rail. Leave the elbow free to bend.
  const supports=['base','outer'].map(rail=>{
    const band=new T.Mesh(new T.CylinderGeometry(.086,.086,.029,40,1,true),bandMaterial);
    const guide=new T.Mesh(new T.CylinderGeometry(.006,.006,1,12),bandMaterial);
    pipe.add(band,guide);
    return {rail,band,guide};
  });
  const tube=new T.Mesh(undefined,rubber);pipe.add(tube);
  const marker=new T.Mesh(new T.SphereGeometry(.019,24,12),new T.MeshBasicMaterial({color:0x0082de,depthTest:false}));
  marker.renderOrder=100;scene.add(marker);
  const inlet=V(-.35,.455,-.165), upperClamp=V(-.14,.455,-.165);
  const wallInlet=V(-.079,-.235,0), wallNeck=V(.015,-.235,0);
  const inPipe=(node,x,y,z)=>pipe.worldToLocal(node.localToWorld(V(x,y,z)));
  function wallHose(){
    // The connection stays normal to the wall. Both bands travel with the arm.
    // Blend in the yaw over the free section; allow slack at either limit.
    const yaw=pivot.rotation.y,turn=Math.sin(yaw)**2,axis=V(0,1,0);
    const points=[wallInlet,wallNeck,V(.085,-.235,0),V(.131,-.235,0),
      V(.295,-.31-.09*turn,0).applyAxisAngle(axis,yaw*.25),
      V(.397,-.38-.055*turn,-.02).applyAxisAngle(axis,yaw*.64),
      inPipe(pivot,.45,-.432,-.11),
      inPipe(pivot,.595,-.5,-.155),
      inPipe(outer,.21,-.124,-.14),inPipe(outer,.38,-.11,-.135),
      inPipe(mouth,-.16,0,0),inPipe(mouth,-.052,0,0)];
    return smoothHose(points);
  }
  function ceilingHose(){
    // The inlet points along +X. Positive yaw folds the duct back towards
    // that inlet, so allow more space for the two bends on this side.
    const yaw=pivot.rotation.y,axis=V(0,1,0),extra=Math.max(0,yaw/Math.PI);
    const reach=.16+.06*extra;
    const points=[inlet,upperClamp,V(.02,.455,-.165),V(reach,.455,-.165)];
    for(let i=0;i<=4;i++){
      const t=i/4;
      const depth=.205+extra*(.025+.155*Math.cos(Math.PI*t)**2);
      const p=V(reach-(reach+.08+.07*extra)*t,.235-.205*t,-depth);
      points.push(p.applyAxisAngle(axis,yaw*t));
    }
    points.push(V(-.10-.05*extra,-.2-.06*extra,-.205-.04*extra).applyAxisAngle(axis,yaw),
      inPipe(outer,.20-.035*extra,-.185-.03*extra,-.19),inPipe(outer,.36,-.11,-.15),
      inPipe(mouth,-.16,0,0),inPipe(mouth,-.052,0,0));
    return smoothHose(points);
  }
  function smoothHose(points){
    const first=points[0],last=points.at(-1);
    // Smooth the bends with repeated B-spline subdivision. Clamp both ends
    // to keep the inlet straight and the last ribs inside the nozzle.
    let smooth=points;
    for(let pass=0;pass<3;pass++){
      let dense=[...Array(6).fill(first),...smooth.flatMap(p=>[p,p]),...Array(6).fill(last)];
      for(let k=0;k<7;k++){
        dense=dense.slice(1).map((p,i)=>p.clone().lerp(dense[i],.5));
      }
      smooth=[first,...dense.slice(3,-3),last];
    }
    return smooth;
  }
  // Keep the folds at the fixed end stationary as the free length flexes.
  class HosePath extends T.CatmullRomCurve3 {
    constructor(points,wallMode){
      super(points);
      this.arcLengthDivisions=500;
      this.ribs=wallMode?91:110;
      this.split=(wallMode?5:11)/this.ribs;
      this.fixedLength=wallMode?wallInlet.distanceTo(wallNeck):inlet.distanceTo(upperClamp);
    }
    getUtoTmapping(u,distance){
      if(distance!==undefined)return super.getUtoTmapping(u,distance);
      // Roundoff at the nozzle can put the lookup just beyond the length table.
      if(u<=0||u>=1)return Math.max(0,Math.min(1,u));
      const split=this.split,fixed=this.fixedLength/this.getLength();
      const fraction=u<=split ? fixed*u/split : fixed+(1-fixed)*(u-split)/(1-split);
      return super.getUtoTmapping(fraction);
    }
  }
  function bend(wallMode){
    const curve=new HosePath(wallMode?wallHose():ceilingHose(),wallMode);
    const ribs=curve.ribs;
    const steps=ribs*4, sides=24;
    const geo=new T.TubeGeometry(curve,steps,.08,sides,false);
    const pos=geo.attributes.position, normal=geo.attributes.normal;
    for(let i=0;i<=steps;i++){
      const d=[.0025,0,-.003,0][i%4];
      for(let k=0;k<=sides;k++){
        const j=i*(sides+1)+k;
        pos.setXYZ(j,pos.getX(j)+normal.getX(j)*d,pos.getY(j)+normal.getY(j)*d,pos.getZ(j)+normal.getZ(j)*d);
      }
    }
    geo.computeVertexNormals();
    tube.geometry.dispose();tube.geometry=geo;
    supports.forEach(({rail,band,guide})=>{
      const base=rail==='base';
      const end=base ? (wallMode?inPipe(elbow,0,0,0):V(0,.61,0)) : inPipe(outer,.66,0,0);
      const start=base?V():inPipe(elbow,0,0,0);
      const axis=end.clone().sub(start).normalize();
      const station=base ? (wallMode ? .50 : upperClamp.y) : .43;
      const target=start.clone().addScaledVector(axis,station);
      let u;
      if(base&&!wallMode)u=curve.getUtoTmapping(curve.split);
      else{
        // Intersect the hose with the plane through the clamp on its rail.
        let lo=base ? 0 : .60,hi=base ? .60 : 1;
        for(let i=0;i<14;i++){
          const mid=(lo+hi)/2;
          if(curve.getPoint(mid).sub(target).dot(axis)<0)lo=mid;
          else hi=mid;
        }
        u=(lo+hi)/2;
      }
      band.position.copy(curve.getPoint(u));
      band.quaternion.setFromUnitVectors(V(0,1,0),curve.getTangent(u));
      const pos=band.position;
      const span=target.sub(pos);
      guide.scale.y=Math.max(0,span.length()-.074);
      guide.position.copy(pos).addScaledVector(span.normalize(),.074+guide.scale.y/2);
      guide.quaternion.setFromUnitVectors(V(0,1,0),span);
    });
  }
  stage.insertBefore(canvas,pin);
  let az=rad(23),alt=rad(13),scale=1,shift=V(),selected,wallMode=true;
  let frame=0,pose=null,dirty=false;
  function request(){if(!frame)frame=requestAnimationFrame(render)}
  function move(next){pose=next;dirty=true;request()}
  function apply(){
    const {mount,yaw,height,extension,tilt,side,hose,active}=pose;
    wallMode=mount==='wall';
    wall.visible=shoulder.visible=wallMode;ceiling.visible=swivel.visible=!wallMode;
    if(wallMode){
      pivot.position.set(0,0,0);
      elbow.position.set(.688,-.398,0);
    }else{
      pivot.position.copy(swivelOrigin);
      elbow.position.copy(swivelOrigin).negate();
    }
    pivot.rotation.y=rad(yaw);
    outer.rotation.z=rad(-90+.9*height);
    inner.position.x=.716+extension*.001;
    tip.quaternion.setFromAxisAngle(V(0,side,tilt).normalize(),rad(Math.hypot(side,tilt)));
    model.updateMatrixWorld(true);
    pipe.visible=hose;
    if(hose)bend(wallMode);
    selected={yaw:wallMode?shoulder:swivel,height:elbow,extension:outer,tilt:tip,side:tip}[active];
    marker.position.copy(selected.localToWorld(active==='extension'?V(.677,0,0):V()));
    pin.textContent={yaw:'旋回軸',height:'関節',extension:'伸縮部',tilt:'吸引口',side:'吸引口'}[active];
    dirty=false;
  }
  // Project the full travel envelope, not the current pose. Only the mount
  // and viewing direction determine the frame, even with the hose hidden.
  function frameRange(axis){
    const m=camera.matrixWorldInverse.elements;
    const x=m[axis],y=m[axis+4],z=m[axis+8];
    function extent(sign){
      // The wall arm stays in the forward semicircle. The ceiling arm
      // can turn through a full circle. Both lower from horizontal to down.
      const horizontal=wallMode&&sign*x<0 ? Math.abs(z) : Math.hypot(x,z);
      const elbowOffset=wallMode ? .688*horizontal-.398*sign*y : 0;
      const reach=.986*Math.hypot(horizontal,Math.min(0,sign*y));
      // Allow for the tilted nozzle, the duct and the fixed bracket.
      const bracket=wallMode ? .16 : .61*sign*y+.16;
      return Math.max(bracket,elbowOffset+reach+.29);
    }
    const low=-extent(-1),high=extent(1);
    return {center:(high+low)/2,size:high-low};
  }
  function render(){
    frame=0;
    const width=stage.clientWidth,height=stage.clientHeight;
    if(!pose||!width||!height)return;
    if(dirty)apply();
    const aspect=width/height;
    const dir=V(Math.sin(az)*Math.cos(alt),Math.sin(alt),Math.cos(az)*Math.cos(alt));
    camera.position.copy(dir).multiplyScalar(6);camera.lookAt(0,0,0);camera.updateMatrixWorld();
    const horizontal=frameRange(0),vertical=frameRange(1);
    const half=Math.max(vertical.size,horizontal.size/aspect)/(2*scale);
    const x=horizontal.center+shift.x,y=vertical.center+shift.y;
    Object.assign(camera,{left:x-half*aspect,right:x+half*aspect,bottom:y-half,top:y+half});
    camera.updateProjectionMatrix();
    const pt=marker.position.clone().project(camera);
    const px=(pt.x+1)*width/2,py=(1-pt.y)*height/2;
    pin.hidden=px<0||px>width||py<0||py>height;
    // Keep the label off the projected arm, including steep and overhead views.
    const base=wallMode?shoulder.getWorldPosition(V()):ceiling.localToWorld(V(0,.61,0));
    const path=[base,...[elbow,inner,tip,mouth].map(o=>o.getWorldPosition(V()))].map(point=>{
      const v=point.project(camera);
      return [(v.x+1)*width/2,(1-v.y)*height/2];
    });
    const score=([x,y])=>{
      if(x<37||x>width-37||y<17||y>height-17)return -1;
      // Keep the wall pivot label stationary while the arm passes below it.
      if(selected===shoulder)return Math.hypot(x-width/2,y-height/2);
      let best=10;
      for(let i=1;i<path.length;i++) for(let n=0;n<=16;n++){
        const dx=path[i][0]-path[i-1][0],dy=path[i][1]-path[i-1][1];
        best=Math.min(best,Math.hypot((path[i-1][0]+dx*n/16-x)/43,(path[i-1][1]+dy*n/16-y)/27));
      }
      return Math.min(best,1.85);
    };
    const offsets=[[48,-42],[-48,-42],[48,42],[-48,42],[0,-58],[0,58],[72,0],[-72,0]];
    if(selected===swivel)offsets.unshift([88,0],[-88,0]);
    const positions=offsets.map(([x,y])=>[px+x,py+y]);
    const [lx,ly]=positions.sort((a,b)=>score(b)-score(a))[0];
    pin.style.left=lx+'px';pin.style.top=ly+'px';
    pin.style.setProperty('--leader-length',Math.max(0,Math.hypot(px-lx,py-ly)-5)+'px');
    pin.style.setProperty('--leader-angle',Math.atan2(py-ly,px-lx)+'rad');
    renderer.render(scene,camera);
  }
  new ResizeObserver(()=>{
    if(!stage.clientWidth)return;
    renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    renderer.setSize(stage.clientWidth,stage.clientHeight,false);
    request();
  }).observe(stage);
  function view(v){
    az=v==='iso'?rad(23):0;alt=v==='iso'?rad(13):v==='top'?rad(89.99):0;
    scale=1;shift.set(0,0,0);request();
  }
  function orbit(dx,dy){
    az-=dx;alt=Math.max(-1.55,Math.min(1.55,alt+dy));onOrbit();request();
  }
  function zoom(n){scale=Math.max(.6,Math.min(3.5,scale*1.18**n));request()}
  canvas.onwheel=e=>{if(e.ctrlKey||document.activeElement===canvas){e.preventDefault();zoom(-Math.sign(e.deltaY))}};
  canvas.onkeydown=e=>{
    const action={ArrowLeft:()=>orbit(-.2,0),ArrowRight:()=>orbit(.2,0),ArrowUp:()=>orbit(0,.15),ArrowDown:()=>orbit(0,-.15),
      '+':()=>zoom(1),'=':()=>zoom(1),'-':()=>zoom(-1)}[e.key];
    if(action){e.preventDefault();action()}
  };
  const fingers=new Map();
  canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);fingers.set(e.pointerId,[e.clientX,e.clientY])};
  canvas.onpointermove=e=>{
    const old=fingers.get(e.pointerId);if(!old)return;
    const dx=e.clientX-old[0],dy=e.clientY-old[1];
    fingers.set(e.pointerId,[e.clientX,e.clientY]);
    if(fingers.size===2){
      const other=[...fingers.entries()].find(([id])=>id!==e.pointerId)[1];
      const dist=(x,y)=>Math.max(1,Math.hypot(x-other[0],y-other[1]));
      zoom(Math.log(dist(e.clientX,e.clientY)/dist(...old))/Math.log(1.18));
    }else if(e.shiftKey){shift.x-=dx*.004/scale;shift.y+=dy*.004/scale;request()}
    else orbit(dx*5/stage.clientWidth,dy*3/stage.clientHeight);
  };
  canvas.onpointercancel=canvas.onlostpointercapture=canvas.onpointerup=e=>fingers.delete(e.pointerId);
  return {move,view,zoom};
}
