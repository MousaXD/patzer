import {describe,it,expect} from 'vitest';
import {immutableBuildAssets,staticCacheControl,loadImmutableBuildAssets} from '../src/staticAssetPolicy.js';
describe('static build asset caching',()=>{
  it('only marks actually manifested fingerprinted output immutable',()=>{
    const assets=immutableBuildAssets({'index.html':{file:'assets/index-BDbOkVq4.js',css:['assets/index-ABC12345.css'],assets:['assets/board-move-C0BSDuEi.wav','fonts/stable.woff2']},'lazy':{file:'assets/Review-BkYPzo5J.js'},'odd':{file:'assets/../private-abcdefgh.js'}});
    expect([...assets].sort()).toEqual(['/assets/Review-BkYPzo5J.js','/assets/board-move-C0BSDuEi.wav','/assets/index-ABC12345.css','/assets/index-BDbOkVq4.js']);
    for(const path of assets)expect(staticCacheControl(path,assets)).toBe('public, max-age=31536000, immutable');
    for(const path of ['/index.html','/theme-init.js','/assets/unlisted-abcdefgh.js','/fonts/stable.woff2','/api/me'])expect(staticCacheControl(path,assets)).toBe('no-cache');
  });
  it('fails closed for legacy or invalid manifests',()=>{
    expect(immutableBuildAssets(null).size).toBe(0);
    expect(immutableBuildAssets([{file:'assets/index-BDbOkVq4.js'}]).size).toBe(0);
    expect(staticCacheControl('/assets/index-BDbOkVq4.js',loadImmutableBuildAssets('/nonexistent-fixture'))).toBe('no-cache');
  });
});
