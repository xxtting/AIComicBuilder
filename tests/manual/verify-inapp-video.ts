import Database from 'better-sqlite3';

const APP = 'http://127.0.0.1:3100';
const UID = '77f5d503c753465bbb4daa6164620d05';
const H = { 'Content-Type': 'application/json', 'x-user-id': UID };
const PROJECT = 'xfEqeyxF41bH';
const EPISODE = 'ep_b_test';
const SHOT = 'sh_b_test';

const SHOT_PROMPT =
  '红熊猫墨墨，赛博朋克霓虹雨夜都市的街道，暗红毛发，黑色机能风冲锋衣带青色发光条纹，' +
  '湿漉漉的柏油路面反射着霓虹招牌';
const MOTION =
  'The red panda walks forward through the neon-lit rainy street at night, ' +
  'camera slowly pushes in, rain streaks, wet asphalt reflections.';

const db = new Database('data/aicomic.db');
const epCols = [
  'id', 'project_id', 'title', 'sequence', 'idea', 'script', 'outline', 'status',
  'generation_mode', 'description', 'keywords', 'script_hash', 'color_palette',
  'target_duration', 'bgm_url', 'created_at', 'updated_at',
];
const epVals = [
  EPISODE, PROJECT, '测试第1集', 1, '红熊猫在雨夜都市送信', '内联', '', 'draft',
  'keyframe', '红熊猫雨夜都市', '', '', '', 0, '', Date.now(), Date.now(),
];
db.prepare(
  `insert or replace into episodes (${epCols.join(', ')}) values (${epCols.map(() => '?').join(', ')})`,
).run(...epVals);
db.prepare('insert or replace into shots (id, project_id, sequence, prompt, motion_script, camera_direction, duration, video_script, video_prompt, transition_in, transition_out, episode_id, version_id, scene_id, composition_guide, focal_point, depth_of_field, sound_design, music_cue, costume_overrides, is_stale, status) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .run(SHOT, PROJECT, 1, SHOT_PROMPT, MOTION, 'push_in', 2, '', '', 'cut', 'cut', EPISODE, null, null, '', '', 'medium', '', '', '', 0, 'pending');
db.close();
console.log('已种 episode/shot');

async function post(action, payload, episodeId) {
  const t0 = Date.now();
  const res = await fetch(APP + '/api/projects/' + PROJECT + '/generate', {
    method: 'POST', headers: H,
    body: JSON.stringify({ action, payload: payload ?? {}, episodeId }),
    // ComfyUI renders take minutes; undici's default 300s header timeout
    // would abort the request while the app is still working.
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  const text = await res.text();
  console.log('[' + action + ']', res.status, ((Date.now() - t0) / 1000).toFixed(1) + 's', text.slice(0, 300));
  return text;
}

console.log('--- [1/3] 批量帧生成（Qwen-Image）---');
await post('batch_frame_generate', { ratio: '16:9' }, EPISODE);
console.log('--- [2/3] 单镜头视频生成（MiniMax H3）---');
await post('single_video_generate', { shotId: SHOT }, EPISODE);
console.log('--- [3/3] 合成（FFmpeg）---');
await post('video_assemble', {}, EPISODE);
