import fs from 'node:fs';

const APP = 'http://127.0.0.1:3100';
const UID = '77f5d503c753465bbb4daa6164620d05';

async function pickShot() {
  const res = await fetch(`${APP}/api/projects/6sD1qqMmVIlT/characters`, { headers: { 'x-user-id': UID } });
  const chars = await res.json();
  return chars;
}

interface Shot { id: string; sequence: number; prompt?: string }

async function main() {
  // 取一个已出图的镜头，用它的首帧提示词做对照
  const { default: db } = await import('node:sqlite');
  const d = new db('data/aicomic.db', { readOnly: true });
  const row = d.prepare("select a.prompt, a.shot_id, s.sequence from shot_assets a join shots s on s.id=a.shot_id where s.project_id='6sD1qqMmVIlT' and a.type='first_frame' and a.file_url is not null order by a.updated_at desc limit 1").get();
  const prompt: string = row.prompt;
  console.log('镜头', row.sequence, '| 提示词长度', prompt.length);

  const cfg = JSON.parse(fs.readFileSync('/tmp/modelcfg.json', 'utf8'));
  const modelCfg = {
    image: {
      protocol: 'comfyui',
      baseUrl: 'http://192.168.0.33:8188',
      apiKey: '',
      modelId: 'default',
      workflow: JSON.parse(fs.readFileSync('/tmp/comfy_workflow.json', 'utf8')),
    },
  };

  const { ComfyUIProvider } = await import('@/lib/ai/providers/comfyui');
  const provider = new ComfyUIProvider({ baseUrl: 'http://192.168.0.33:8188', workflow: modelCfg.image.workflow, uploadDir: './uploads' });

  const cases: Array<{ name: string; prompt: string }> = [
    { name: 'A_短提示词_100字', prompt: prompt.slice(0, 100) },
    { name: 'B_短提示词_100字_再来一次', prompt: prompt.slice(0, 100) },
    { name: 'C_原提示词_完整', prompt },
  ];

  for (const c of cases) {
    const t0 = Date.now();
    try {
      const out = await provider.generateImage(c.prompt, { size: '1152x640', aspectRatio: '16:9' });
      console.log(c.name, '->', ((Date.now() - t0) / 1000).toFixed(1), '秒', out);
    } catch (err) {
      console.log(c.name, '-> 失败', ((Date.now() - t0) / 1000).toFixed(1), '秒', String(err).slice(0, 160));
    }
  }
}

main().catch((e) => console.error('bench failed', e.message));
