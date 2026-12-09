import { checkWebRelease, webRoot } from '../server/web-release.js';
if (!checkWebRelease().ready) {
  console.log('网页产物缺失或与源码不符，正在重新构建。');
  const { build } = await import('vite');
  await build({ root: webRoot });
}
if (!checkWebRelease().ready) throw Error('网页版本核验未通过，服务未启动。');
