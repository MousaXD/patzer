// The Vite manifest identifies actual fingerprinted build output, rather
// than trusting a URL that merely looks hashed. Old builds fail closed.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function immutableBuildAssets(value:unknown):ReadonlySet<string>{
  const paths=new Set<string>();
  if(!value||typeof value!=='object'||Array.isArray(value))return paths;
  const add=(path:unknown)=>{
    if(typeof path==='string'&&/^assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:js|mjs|css|svg|png|jpg|jpeg|webp|woff2?|wav|mp3)$/.test(path))paths.add('/'+path);
  };
  for(const entry of Object.values(value)){
    if(!entry||typeof entry!=='object')continue;
    add(entry.file);
    for(const key of ['css','assets'])if(Array.isArray(entry[key]))for(const path of entry[key])add(path);
  }
  return paths;
}
export function loadImmutableBuildAssets(dist:string):ReadonlySet<string>{
  try{return immutableBuildAssets(JSON.parse(readFileSync(join(dist,'.vite','manifest.json'),'utf8')));}
  catch{return new Set();}
}
export function staticCacheControl(path:string,assets:ReadonlySet<string>){
  return assets.has(path)?'public, max-age=31536000, immutable':'no-cache';
}
