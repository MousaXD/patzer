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
  it('requires a manifest-listed fingerprint and preserves no-cache on entry and fallback routes',()=>{
    const manifest={
      'index.html':{file:'assets/index-ABCdef12.js',css:['assets/index-ZYXwvu90.css'],assets:['assets/board-move-FEDcba98.wav']},
      'src/page.ts':{file:'assets/Page-12345678.js'},
      'bad':{file:'assets/../secrets-12345678.js',css:['assets/valid-1234567.css','assets/other-123456789.js']},
    };
    const immutable=immutableBuildAssets(manifest);
    expect([...immutable].sort()).toEqual([
      '/assets/Page-12345678.js','/assets/board-move-FEDcba98.wav',
      '/assets/index-ABCdef12.js','/assets/index-ZYXwvu90.css',
    ]);
    for(const path of ['/','/index.html','/theme-init.js','/assets/index-ABCdef12.js/','/assets/index-ABCdef12.js.map',
      '/assets/index-ABCdef12.js?cache=1','/assets/unlisted-12345678.js','/api/openings/explorer'])
      expect(staticCacheControl(path,immutable)).toBe('no-cache');
    for(const path of immutable)expect(staticCacheControl(path,immutable)).toBe('public, max-age=31536000, immutable');
  });
});
