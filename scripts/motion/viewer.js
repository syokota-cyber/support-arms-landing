const root = document.querySelector('#viewer360-header');
const $ = selector => root.querySelector(selector);
const buttons = (selector, handler) => root.querySelectorAll(selector).forEach(b => {
  b.onclick = () => handler(b);
});
function choose(selector, key, selected) {
  root.querySelectorAll(selector).forEach(b => b.setAttribute('aria-pressed', b.dataset[key] === selected));
}

const initial = {yaw:0, height:40, extension:100, tilt:0, side:0};
const pose = {...initial};
let mount = 'wall', hose = true, active = 'extension', renderer;
const axes = {
  yaw: ['左右に振る', '旋回', -90, 90, 1, '左 90°', '右 90°', 0],
  height: ['先端を上下する', '角度保持', 0, 100, 1, '下げる', '上げる', 1],
  extension: ['伸ばす・縮める', '伸縮', 0, 250, 5, '最短', '＋250 mm', 2],
  tilt: ['吸引口の傾き', '吸引口の向き', -30, 30, 1, '下向き', '上向き', 3],
  side: ['吸引口の左右', '吸引口の向き', -30, 30, 1, '左向き', '右向き', 3],
};
const controls = {};
let tween = 0;
function stop() {cancelAnimationFrame(tween)}
function adjust(key, value) {
  stop();
  for (const axis in pose) pose[axis]=Number(controls[axis].value);
  active = key;
  pose[key] = value;
  // Clamp the combined tilt to the ball joint cone.
  if (key === 'side' || key === 'tilt') {
    const other = key === 'tilt' ? 'side' : 'tilt';
    const max = Math.floor(Math.sqrt(900-value*value));
    pose[other] = Math.min(max,Math.max(-max,pose[other]));
  }
  update();
}
for (const [key, [name,,min,max,step,left,right]] of Object.entries(axes)) {
  const field = document.createElement('div');
  field.className='arm-field';
  field.innerHTML = `<div class="arm-row"><label for="motion-${key}">${name}</label><output for="motion-${key}"></output></div>
    <input type="range" id="motion-${key}" min="${min}" max="${max}" step="${step}">
    <div class="arm-ends"><span>${left}</span><span>${right}</span></div>`;
  $('#arm-controls').append(field);
  const input = controls[key] = field.querySelector('input');
  input.oninput = () => adjust(key, input.valueAsNumber);
  input.onfocus = () => {
    active=key;update();
    if(matchMedia('(max-width:860px) and (min-height:621px)').matches && input.matches(':focus-visible')){
      input.scrollIntoView({block:'nearest',behavior:'instant'});
    }
  };
}
function update() {
  const wall = mount === 'wall', max = wall ? 90 : 180;
  const yaw = controls.yaw;
  yaw.min=-max; yaw.max=max;
  yaw.nextElementSibling.firstChild.textContent='左 '+max+'°';
  yaw.nextElementSibling.lastChild.textContent='右 '+max+'°';
  for (const [key, input] of Object.entries(controls)) {
    let n=Math.round(pose[key]);
    const label = key==='height' ? (n===100?'水平':n===0?'真下':n+'%') :
      key==='extension' ? '+'+n+' mm' : (key==='yaw'||key==='side') ?
        (n===0?'':n<0?'左 ':'右 ')+Math.abs(n)+'°' : n+'°';
    input.value=n;
    input.setAttribute('aria-valuetext',label);
    input.previousElementSibling.lastChild.textContent=label;
  }
  choose('[data-mount]','mount',mount);
  $('#arm-hose').setAttribute('aria-pressed',hose);
  $('#arm-hose').textContent=hose?'ダクトあり':'ダクトなし';
  $('#arm-proviso').textContent=wall?'':' 天井取付型の旋回は、動画を基にした仮設定です。';
  $('#arm-play').textContent='▶　'+axes[active][1]+'を実写で見る';
  renderer?.move({mount,hose,active,...pose});
}
function camera(view) {
  choose('[data-view]','view',view);
  renderer?.view(view);
}
buttons('[data-mount]',b=>{
  if(mount===b.dataset.mount)return;
  stop();mount=b.dataset.mount;pose.yaw=0;active='yaw';update();camera('iso');
});
buttons('[data-view]',b=>camera(b.dataset.view));
buttons('[data-zoom]',b=>renderer?.zoom(+b.dataset.zoom));
$('#arm-reset').onclick=()=>{
  stop();Object.assign(pose,initial);active='extension';hose=true;update();camera('iso');
};
$('#arm-hose').onclick=()=>{hose=!hose;update()};
buttons('[data-pose]',b=>{
  stop();
  const p=b.dataset.pose;
  const target={...initial, height:p==='long'?78:p==='up'?100:12, extension:p==='long'?250:p==='up'?75:0};
  active=p==='up'?'height':'extension';
  const from={...pose},start=performance.now();
  camera('iso');
  function step(t){
    const f=matchMedia('(prefers-reduced-motion: reduce)').matches?1:Math.min(1,Math.max(0,(t-start)/580));
    for(const k in pose)pose[k]=from[k]+(target[k]-from[k])*(.5-.5*Math.cos(Math.PI*f));
    update();
    if(f<1)tween=requestAnimationFrame(step);
  }
  tween=requestAnimationFrame(step);
});
const movie=$('#arm-movie'), video=movie.querySelector('video');
$('#arm-play').onclick=()=>{
  const index=mount==='ceiling'&&active==='yaw'?4:axes[active][7];
  const chapter=document.querySelectorAll('[data-explainer-seek]')[index];
  $('#arm-chapter').textContent=axes[active][1]+(index===4?'（天井取付型）':'（壁取付型）');
  if(!video.src)video.src=document.querySelector('.explainer__video source:last-of-type').src;
  document.querySelector('.explainer__video').pause();
  movie.showModal();video.currentTime=+chapter.dataset.explainerSeek;
  video.play().catch(()=>{ /* native playback controls remain available */ });
};
$('#arm-close').onclick=()=>movie.close();
movie.onclose=()=>video.pause();

let started=false;
async function init(){
  if(started||$('#arm-demo').hidden)return;
  started=true;
  try{
    const {createScene}=await import('./scene.js?v=20261214-satin');
    renderer=await createScene($('#arm-stage'),$('#arm-pin'),()=>choose('[data-view]','view',''));
    $('#arm-status').hidden=true;update();
    camera($('[data-view][aria-pressed=true]')?.dataset.view||'iso');
  }catch(err){
    console.error('Arm viewer',err);
    $('#arm-status').textContent='3Dを表示できません。実写ボタンから動きを確認できます。';
  }
}
const observer=new IntersectionObserver(entries=>{
  if(entries.some(e=>e.isIntersecting)){observer.disconnect();init()}
},{rootMargin:'350px'});
observer.observe(root);
buttons('[data-panel]',b=>{
  const mode=b.dataset.panel;
  choose('[data-panel]','panel',mode);
  $('#arm-demo').hidden=mode!=='arm-demo';$('#arm-look').hidden=mode!=='arm-look';
  $('.motion-title .section-subtitle').textContent=mode==='arm-demo'?'画面をドラッグして視点を変更。スライダーでアームを動かせます。':'外観を切り替えて確認できます。ARは対応端末で利用できます。';
  if(mode==='arm-demo'){init();return}
  const el=$('#product-viewer');
  if(!el.hasAttribute('src'))el.setAttribute('src',el.dataset.initialSrc);
  if(!customElements.get('model-viewer')&&!document.getElementById('arm-library')){
    const lib=document.createElement('script');lib.type='module';lib.id='arm-library';
    lib.src='https://unpkg.com/@google/model-viewer/dist/model-viewer.min.js';
    lib.onerror=()=>{el.querySelector('[slot=poster]').textContent='外観の表示にはインターネット接続が必要です。';lib.remove()};
    document.head.append(lib);
  }
});
update();
