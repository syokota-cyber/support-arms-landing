// node tools/build-motion-vendor.mjs [directory containing three@0.181.2]
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {copyFileSync,readFileSync,writeFileSync,chmodSync} from 'node:fs';
const dir=resolve(process.argv[2] || 'node_modules/three');
if(JSON.parse(readFileSync(dir+'/package.json')).version!=='0.181.2') throw Error('Use three@0.181.2');
await build({stdin:{contents:`
 export { WebGLRenderer, Scene, OrthographicCamera, Vector3, Color, Mesh, Group,
 MeshStandardMaterial, TubeGeometry, CatmullRomCurve3, CylinderGeometry, HemisphereLight,
 DirectionalLight, PMREMGenerator, ACESFilmicToneMapping, SphereGeometry, MeshBasicMaterial,
 DoubleSide, Quaternion, Box3 } from './build/three.module.js';
 export {GLTFLoader} from './examples/jsm/loaders/GLTFLoader.js';
 export {RoomEnvironment} from './examples/jsm/environments/RoomEnvironment.js';
`,resolveDir:dir},bundle:true,format:'esm',minify:true,outfile:'assets/motion/three.js',banner:{js:'/*! three.js r181 | MIT | see three-LICENSE.txt */'}});
copyFileSync(dir+'/LICENSE','assets/motion/three-LICENSE.txt');

const bundle='assets/motion/three.js';
writeFileSync(bundle,readFileSync(bundle,'utf8').replace(/[ \t]+$/gm,''));
chmodSync('assets/motion/three-LICENSE.txt',0o644);
