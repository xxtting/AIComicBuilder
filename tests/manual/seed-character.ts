import Database from 'better-sqlite3';

const db = new Database('/root/.openclaw/workspace/projects/ai-comic-builder/data/aicomic.db');
const PROJECT = 'eXq7Gv2gmPKE';

const rows = db.prepare('select id, name, reference_image from characters where project_id = ?').all(PROJECT);
console.log('已有角色:', rows.length);

if (rows.length === 0) {
  db.prepare(
    'insert into characters (id, project_id, name, description, visual_hint, reference_image, reference_image_history, scope, performance_style, height_cm, body_type, is_stale) values (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    'ch_test_momo',
    PROJECT,
    '墨墨',
    '红熊猫，赛博朋克霓虹雨夜都市的夜班信使。蓬松的暗红色毛发，圆耳，琥珀色眼睛机敏警觉。'
      + '穿黑色机能风冲锋衣，肩部有发光青色条纹，腰间挂发光信筒，四爪利落。'
      + '整体风格：赛博朋克 3D CG 渲染，低饱和暗沉色调，电影感布光。',
    '',
    null,
    '[]',
    'main',
    '',
    0,
    'average',
    0,
  );
  console.log('已插入角色 ch_test_momo');
}

const after = db
  .prepare('select id, name, reference_image from characters where project_id = ?')
  .all(PROJECT) as Array<{ id: string; name: string; reference_image: string | null }>;
console.log(
  '现在角色数:',
  after.length,
  after.map((c) => c.name + ':' + (c.reference_image ?? 'no-image')).join(', '),
);
db.close();
