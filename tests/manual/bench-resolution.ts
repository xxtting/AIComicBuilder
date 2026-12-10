import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';


async function main() {
  const db = new DatabaseSync('data/aicomic.db', { readOnly: true });
  // 取最近完成的一个镜头（3 张参考图）的提示词与参考图
  const row = db.prepare("select a.shot_id, s.sequence, a.prompt from shot_assets a join shots s on s.id=a.shot_id where s.project_id='6sD1qqMmVIlT' and a.type='first_frame' and a.file_url is not null and a.file_url<>'' order by a.updated_at desc limit 1").get();
  const chars = db.prepare("select name, reference_image from characters where project_id='6sD1qqMmVIlT' and reference_image is not null and reference_image<>''").all();
  console.log('基准镜头:', row.sequence, '| 提示词长度', row.prompt.length, '| 可用角色图', chars.length);

  const workflow = fs.readFileSync('/tmp/comfy_workflow.json', 'utf8');
  const { ComfyUIProvider } = await import('@/lib/ai/providers/comfyui');
  const provider = new ComfyUIProvider({ baseUrl: 'http://192.168.0.33:8188', workflow, uploadDir: './uploads' });

  const refs = chars.slice(0, 3).map((c) => c.reference_image as string);
  const cases = [
    { name: 'A_1152x640_现状', size: '1152x640' },
    { name: 'B_768x432_降一档', size: '768x432' },
    { name: 'C_1152x640_复测', size: '1152x640' },
  ];

  for (const c of cases) {
    const t0 = Date.now();
    try {
      const out = await provider.generateImage(row.prompt, {
        size: c.size, aspectRatio: '16:9', quality: 'hd', referenceImages: refs,
      });
      console.log(c.name, '->', ((Date.now() - t0) / 1000 / 60).toFixed(1), '分钟', out);
    } catch (err) {
      console.log(c.name, '-> 失败', ((Date.now() - t0) / 1000).toFixed(0), '秒', String(err).slice(0, 200));
    }
  }
}

main().catch((e) => console.error('bench failed', e.message));
