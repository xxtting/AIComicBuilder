import Database from 'better-sqlite3';

const APP = 'http://127.0.0.1:3100';
const UID = '77f5d503c753465bbb4daa6164620d05';
const H = { 'Content-Type': 'application/json', 'x-user-id': UID };

const pRes = await fetch(APP + '/api/projects', {
  method: 'POST', headers: H,
  body: JSON.stringify({ title: 'ComfyUI 四视图验证' }),
});
const project = await pRes.json();
console.log('project ->', pRes.status, project.id);

const db = new Database('data/aicomic.db');
db.prepare(
  'insert or replace into characters (id, project_id, name, description, visual_hint, reference_image, reference_image_history, scope, performance_style, height_cm, body_type, is_stale) values (?,?,?,?,?,?,?,?,?,?,?,?)',
).run(
  'ch_momo_v2', project.id, '墨墨',
  '红熊猫，赛博朋克霓虹雨夜都市的夜班信使。蓬松的暗红色毛发，圆耳，琥珀色眼睛机敏警觉。'
    + '穿黑色机能风冲锋衣，肩部有发光青色条纹，腰间挂发光信筒，四爪利落。'
    + '整体风格：赛博朋克 3D CG 渲染，低饱和暗沉色调，电影感布光。',
  '', null, '[]', 'main', '', 0, 'average', 0,
);
db.close();
console.log('角色已种');

console.log('触发 batch_character_image...');
const t0 = Date.now();
const gen = await fetch(APP + '/api/projects/' + project.id + '/generate', {
  method: 'POST', headers: H,
  body: JSON.stringify({ action: 'batch_character_image' }),
});
const body = await gen.text();
console.log('->', gen.status, ((Date.now() - t0) / 1000).toFixed(1) + 's', body.slice(0, 300));
console.log('PROJECT_ID=' + project.id);
