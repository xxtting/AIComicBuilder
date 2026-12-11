import { buildVideoPrompt } from "@/lib/ai/prompts/video-generate";

const prompt = buildVideoPrompt({
  videoScript: "沈砚攥紧手里的铜钱，指节发白，慢慢抬起头。",
  cameraDirection: "push_in",
  startFrameDesc: "少年蹲在草席边，晨光从侧后方照来",
  endFrameDesc: "少年抬头，眼神绷紧",
  duration: 8,
  characters: [{ id: "c1", name: "沈砚", description: "少年，束发旧纸" }],
  dialogues: [
    { characterName: "沈砚", text: "（低声）册子上我的名字被划掉了。" },
    { characterName: "旁白", text: "天亮之前，他们已经排了两个时辰。", offscreen: true },
  ],
});

console.log(prompt);
