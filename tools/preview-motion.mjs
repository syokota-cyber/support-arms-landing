// Run from the project root. Serve only public LP assets, never the project directory.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const types={html:'text/html; charset=utf-8',js:'text/javascript',css:'text/css',glb:'model/gltf-binary',webp:'image/webp',mp4:'video/mp4',png:'image/png',jpg:'image/jpeg',svg:'image/svg+xml',pdf:'application/pdf',woff2:'font/woff2',ico:'image/x-icon'};
const port=Number(process.argv[2]||8136);
http.createServer((req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost');
    let file=decodeURIComponent(url.pathname).slice(1)||'index.html';
    if(file.endsWith('/'))file+='index.html';
    if(!/^(index\.html|guide-content\.html|(styles|scripts|assets|quote)\/[^\\]+)$/.test(file)||file.split('/').some(p=>p.startsWith('.')))throw Error();
    const stat=fs.statSync(file);
    if(!stat.isFile()||!fs.realpathSync(file).startsWith(process.cwd()+'/'))throw Error();
    const ext=path.extname(file).slice(1);
    let start=0,end=stat.size-1;
    const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    if(range){
      start=Number(range[1]);if(range[2])end=Math.min(end,Number(range[2]));
      if(start>end){res.writeHead(416,{'Content-Range':'bytes */'+stat.size}).end();return}
      res.setHeader('Content-Range',`bytes ${start}-${end}/${stat.size}`);
    }
    res.writeHead(range?206:200,{'Content-Type':types[ext]||'application/octet-stream','Accept-Ranges':'bytes','Content-Length':end-start+1,'Cache-Control':'no-cache'});
    if(req.method==='HEAD'){res.end();return}
    const stream=fs.createReadStream(file,{start,end});res.on('close',()=>stream.destroy());stream.pipe(res);
  }catch{res.writeHead(404).end('Not found')}
}).listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port+'/#viewer360-header'));
