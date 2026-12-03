import test from 'node:test';
import assert from 'node:assert/strict';
import {publicAssetCacheControl,publicAssetEdgeCacheControl} from './public-asset-cache.js';
test('only immutable packaged game resources receive long-lived caching',()=>{
 const prefix='worlds/pvz-previews/'+'a'.repeat(64)+'/';
 for(const name of ['main.pak','properties/default.xml','properties/Layout.xml','properties/partner.xml','properties/partner.xml.sig','properties/partner_logo.jpg'])
  assert.equal(publicAssetCacheControl(prefix+name),'public, max-age=31536000, immutable');
 for(const key of ['users/a/avatar.png','worlds/a/image.jpg',prefix+'index.html',prefix+'unexpected.txt',prefix+'../main.pak','worlds/pvz-previews/latest/main.pak'])
  {assert.equal(publicAssetCacheControl(key),'public, max-age=300, stale-while-revalidate=86400');assert.equal(publicAssetEdgeCacheControl(key),'public, max-age=300, must-revalidate');}
});
test('content-addressed voice readouts are immutable; anything else under tts/ is not',()=>{
 assert.equal(publicAssetCacheControl('tts/'+'b'.repeat(64)+'.mp3'),'public, max-age=31536000, immutable');
 for(const key of ['tts/latest.mp3','tts/'+'b'.repeat(64)+'.wav','tts/'+'B'.repeat(64)+'.mp3','xtts/'+'b'.repeat(64)+'.mp3'])
  {assert.equal(publicAssetCacheControl(key),'public, max-age=300, stale-while-revalidate=86400');assert.equal(publicAssetEdgeCacheControl(key),'public, max-age=300, must-revalidate');}
});
test('the edge never gets the browser\'s stale window, and immutable keys agree on both sides',()=>{
 assert.doesNotMatch(publicAssetEdgeCacheControl('worlds/a/image.jpg'),/stale-while-revalidate/);
 const key='tts/'+'c'.repeat(64)+'.mp3';
 assert.equal(publicAssetEdgeCacheControl(key),publicAssetCacheControl(key));
});
