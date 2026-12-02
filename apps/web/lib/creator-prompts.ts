import { z } from "zod";
import { AI_ENGINE_PREFERENCES } from "@alice/core/ai-gateway";
import { localByokKeysSchema } from "./byok-local";

export const CREATOR_MODES = ["story", "social"] as const;
export type CreatorMode = (typeof CREATOR_MODES)[number];

export const CREATOR_LANGUAGES = ["my", "en"] as const;
export type CreatorLanguage = (typeof CREATOR_LANGUAGES)[number];

export const CREATOR_ASPECT_RATIOS = ["9:16", "16:9", "1:1"] as const;
export type CreatorAspectRatio = (typeof CREATOR_ASPECT_RATIOS)[number];

export const STORY_DURATION_PRESETS = [
  { id: "1m_6", minutes: 1, sceneCount: 6, sceneDurationSec: 10 },
  { id: "3m_12", minutes: 3, sceneCount: 12, sceneDurationSec: 15 },
] as const;
export type StoryDurationPreset = (typeof STORY_DURATION_PRESETS)[number]["id"];

export const STORY_STYLE_PRESETS = [
  "Cinematic 3D",
  "Anime",
  "Pixar-Style Animation",
  "Anthropomorphic Fruit Characters",
  "Photorealistic Drama",
] as const;

export const SOCIAL_STYLE_PRESETS = [
  "Viral Movie Hook",
  "Storytelling Breakdown",
  "Shocking Plot Twist",
  "Emotional Recap Post",
  "Fast 60s Reels Script",
] as const;

export const creatorGenerateRequestSchema = z.object({
  mode: z.enum(CREATOR_MODES),
  topic: z.string().trim().min(2, "Topic must be at least 2 characters").max(2000),
  language: z.enum(CREATOR_LANGUAGES).default("my"),
  stylePreset: z.string().trim().min(1).max(120).default("Cinematic 3D"),
  durationPreset: z.enum(["1m_6", "3m_12"]).default("1m_6"),
  aspectRatio: z.enum(CREATOR_ASPECT_RATIOS).default("9:16"),
  byokGeminiKey: z.string().trim().max(512).optional(),
  localByokKeys: localByokKeysSchema.optional(),
  aiProvider: z.enum(AI_ENGINE_PREFERENCES).optional(),
});

export type CreatorGenerateRequest = z.infer<typeof creatorGenerateRequestSchema>;

export const storyCharacterSchema = z.object({
  name: z.string().trim().min(1),
  visualTraits: z.string().trim().min(1),
  clothing: z.string().trim().min(1),
  role: z.string().trim().min(1),
});

export const storySceneSchema = z.object({
  sceneNumber: z.number().int().min(1),
  durationSec: z.number().int().min(1),
  narration: z.string().trim().min(1),
  imagePrompt: z.string().trim().min(1),
  motionPrompt: z.string().trim().min(1),
});

export const storyCreatorOutputSchema = z.object({
  titles: z.array(z.string().trim().min(1)).min(1),
  badgeSuggestion: z.string().trim().min(1),
  characterBible: z.array(storyCharacterSchema).min(1),
  scenes: z.array(storySceneSchema).min(1),
  posterPrompt: z.string().trim().min(1),
});

export const socialCreatorOutputSchema = z.object({
  hook: z.string().trim().min(1),
  postBody: z.string().trim().min(1),
  narrationScript: z.string().trim().min(1),
  hashtags: z.array(z.string().trim().min(1)).min(1),
  companionImagePrompt: z.string().trim().min(1),
  thumbnailTitle: z.string().trim().min(1),
});

export type StoryCharacter = z.infer<typeof storyCharacterSchema>;
export type StoryScene = z.infer<typeof storySceneSchema>;
export type StoryCreatorOutput = z.infer<typeof storyCreatorOutputSchema>;
export type SocialCreatorOutput = z.infer<typeof socialCreatorOutputSchema>;

export interface CreatorGenerateApiResponse {
  mode: CreatorMode;
  keySource: "byok" | "server" | "mock";
  provider: "gemini" | "openrouter" | "groq" | "openai-compat" | "mock";
  failoverUsed?: boolean;
  modelUsed?: string;
  result: StoryCreatorOutput | SocialCreatorOutput;
}

export function getDurationConfig(preset: StoryDurationPreset) {
  return (
    STORY_DURATION_PRESETS.find((d) => d.id === preset) ?? STORY_DURATION_PRESETS[0]
  );
}

export function buildThumbnailHandoffUrl(opts: {
  title: string;
  badge?: string;
  ratio: CreatorAspectRatio;
}): string {
  const params = new URLSearchParams();
  params.set("title", opts.title.trim() || "MOVIE RECAP");
  if (opts.badge && opts.badge.trim()) {
    params.set("badge", opts.badge.trim());
  }
  params.set("ratio", opts.ratio);
  return `/thumbnail?${params.toString()}`;
}

function aspectRatioFramingHint(ratio: CreatorAspectRatio): string {
  if (ratio === "9:16") return "9:16 vertical composition, centered subject, TikTok/Reels framing";
  if (ratio === "1:1") return "1:1 balanced square framing, centered focal subject";
  return "16:9 cinematic widescreen composition, rule-of-thirds depth";
}

export function buildCreatorSystemPrompt(input: CreatorGenerateRequest): string {
  const targetLang =
    input.language === "my" ? "natural, engaging Burmese (Myanmar Unicode)" : "punchy, vivid English";
  const framing = aspectRatioFramingHint(input.aspectRatio);

  if (input.mode === "story") {
    const dur = getDurationConfig(input.durationPreset);
    return `You are an expert storyboard architect and AI video prompt engineer.
Generate a complete, consistent story production pack for the topic below.

Requirements:
- Style preset: "${input.stylePreset}"
- Aspect ratio & framing: "${framing}"
- Total scenes: EXACTLY ${dur.sceneCount} scenes (~${dur.sceneDurationSec}s each, ${dur.minutes} minute total)
- Titles, badgeSuggestion, and each scene's "narration" MUST be written in ${targetLang}.
- Character names, visualTraits, clothing, role, imagePrompt, motionPrompt, and posterPrompt MUST use crisp, descriptive English optimized for AI image/video generators (Veo, Kling, Runway, Flux).
- CRITICAL CONSISTENCY RULE: Every scene's imagePrompt must explicitly repeat the exact character visualTraits & clothing from characterBible whenever that character appears, plus the style "${input.stylePreset}" and "${input.aspectRatio}".

Return ONLY valid JSON matching this exact schema:
{
  "titles": ["3 catchy title options"],
  "badgeSuggestion": "short 1-3 word badge e.g. EP-01 or PART 1",
  "characterBible": [
    { "name": "...", "visualTraits": "...", "clothing": "...", "role": "..." }
  ],
  "scenes": [
    {
      "sceneNumber": 1,
      "durationSec": ${dur.sceneDurationSec},
      "narration": "spoken narration in ${targetLang}",
      "imagePrompt": "detailed image prompt in English",
      "motionPrompt": "camera & character motion prompt in English"
    }
  ],
  "posterPrompt": "high-impact key art prompt in English with ${framing}"
}`;
  }

  return `You are a viral Burmese & English movie recap and short-form social content writer.
Generate a complete social media & short-video production kit for the topic below.

Requirements:
- Style / Tone: "${input.stylePreset}"
- Aspect ratio: "${framing}"
- "hook", "postBody", "narrationScript", and "thumbnailTitle" MUST be written in ${targetLang}.
- "companionImagePrompt" MUST be written in vivid descriptive English tailored for ${input.aspectRatio}.
- "hashtags" must contain 6 to 10 relevant hashtags (each starting with #).

Return ONLY valid JSON matching this exact schema:
{
  "hook": "scroll-stopping 1-sentence opening hook",
  "postBody": "engaging Facebook / social caption with clean paragraph breaks",
  "narrationScript": "ready-to-voice 45-75s spoken script for TikTok / Studio TTS",
  "hashtags": ["#MovieRecap", "#StoryTime", "..."],
  "companionImagePrompt": "high-CTR visual image prompt in English",
  "thumbnailTitle": "short 3-7 word high-CTR thumbnail headline"
}`;
}

export function buildMockCreatorOutput(
  input: CreatorGenerateRequest,
): StoryCreatorOutput | SocialCreatorOutput {
  const topicClean = input.topic.trim();
  const isMy = input.language === "my";
  const framing = aspectRatioFramingHint(input.aspectRatio);

  if (input.mode === "story") {
    const dur = getDurationConfig(input.durationPreset);
    const leadChar: StoryCharacter =
      input.stylePreset === "Anthropomorphic Fruit Characters"
        ? {
            name: "Mango Kid (Koko)",
            visualTraits: "Expressive anthropomorphic golden mango with large amber eyes, expressive leaf eyebrows, rounded glossy skin",
            clothing: "Tiny red woven scarf and miniature leather adventurer satchel",
            role: "Determined young protagonist",
          }
        : {
            name: "Ko Lin",
            visualTraits: "Lean 24-year-old Southeast Asian man, warm brown eyes, short tousled black hair, subtle scar above left eyebrow",
            clothing: "Worn olive rain jacket over faded charcoal hoodie and dark denim jeans",
            role: "Reluctant hero racing against time",
          };

    const allyChar: StoryCharacter =
      input.stylePreset === "Anthropomorphic Fruit Characters"
        ? {
            name: "Lychee Elder (Uncle Ly)",
            visualTraits: "Wise plump anthropomorphic lychee with snowy whisker tufts and gentle crinkled eyes",
            clothing: "Round brass spectacles and indigo lantern-keeper vest",
            role: "Mentor holding the map clue",
          }
        : {
            name: "May Thu",
            visualTraits: "Young Burmese woman with shoulder-length dark hair tied back, bright determined gaze",
            clothing: "Mustard knit cardigan, silver pendant necklace, canvas crossbody bag",
            role: "Resourceful partner with the missing key",
          };

    const characterBible = [leadChar, allyChar];

    const mySceneBeats = [
      `ညသန်းခေါင် မိုးသည်းထန်နေတဲ့အချိန် "${topicClean}" အဖြစ်အပျက်ကြီး စတင်ခဲ့ပါတယ်။`,
      `${leadChar.name} ဟာ လျှို့ဝှက်သဲလွန်စတစ်ခုကို ရှာတွေ့ပြီး ခရီးစတင်ခဲ့ရပါတယ်။`,
      `လမ်းခရီးမှာ ${allyChar.name} နဲ့ မထင်မှတ်ဘဲ ဆုံတွေ့ပြီး အမှန်တရားတစ်စိတ်တစ်ပိုင်းကို သိလိုက်ရပါတယ်။`,
      `ရုတ်တရက် ပိတ်ဆို့မှုတွေနဲ့ ကြုံတွေ့ရချိန်မှာ နှစ်ယောက်သား အတူတကွ ရင်ဆိုင်ကျော်ဖြတ်ခဲ့ကြပါတယ်။`,
      `နောက်ဆုံးအခန်းမတိုင်ခင် မထင်မှတ်ထားတဲ့ လှည့်ကွက်ကြီးတစ်ခု ပေါ်ထွက်လာခဲ့ပါတယ်။`,
      `အဆုံးသတ်မှာတော့ ရဲစွမ်းသတ္တိနဲ့ မေတ္တာတရားကြောင့် အရာအားလုံး အောင်မြင်စွာ ပြီးဆုံးသွားပါတယ်။`,
    ];

    const enSceneBeats = [
      `Under heavy midnight rain, the story of "${topicClean}" begins with an unexpected discovery.`,
      `${leadChar.name} uncovers a hidden clue that forces an immediate, high-stakes journey.`,
      `Along the neon-lit street, ${allyChar.name} steps out from the shadows with a crucial warning.`,
      `Danger closes in as every exit locks down, testing their trust under pressure.`,
      `Just before hope runs out, a shocking twist flips everything they believed so far.`,
      `In the final dawn light, one brave choice resolves the mystery forever.`,
    ];

    const beats = isMy ? mySceneBeats : enSceneBeats;
    const scenes: StoryScene[] = Array.from({ length: dur.sceneCount }, (_, idx) => {
      const beatBase = beats[idx % beats.length]!;
      const narration =
        idx < beats.length
          ? beatBase
          : isMy
            ? `အပိုင်း (${idx + 1}) — ${beatBase}`
            : `Beat ${idx + 1}: ${beatBase}`;

      const activeChar = idx % 2 === 0 ? leadChar : allyChar;
      const stageTag =
        idx === 0
          ? "establishing opening wide shot"
          : idx === dur.sceneCount - 1
            ? "emotional golden-hour finale shot"
            : idx % 2 === 1
              ? "dramatic close-up reaction shot"
              : "dynamic medium tracking shot";

      return {
        sceneNumber: idx + 1,
        durationSec: dur.sceneDurationSec,
        narration,
        imagePrompt: `${input.stylePreset} style, ${stageTag}, featuring ${activeChar.name} (${activeChar.visualTraits}, wearing ${activeChar.clothing}), scene inspired by "${topicClean}", moody volumetric lighting, ultra-detailed, ${framing}`,
        motionPrompt: `Smooth ${idx % 2 === 0 ? "slow dolly-in" : "cinematic pan-right"} camera movement, natural cloth & hair physics, atmospheric rain/dust particles, subtle expressive facial animation, ${input.aspectRatio}`,
      };
    });

    return {
      titles: isMy
        ? [
            `${topicClean} — မထင်မှတ်ထားတဲ့ ဇာတ်သိမ်း`,
            `နောက်ဆုံးအခန်းအထိ ရင်ခုန်ရမယ့် ${topicClean}`,
            `${topicClean} (အစအဆုံး Recap)`,
          ]
        : [
            `${topicClean}: The Twist Nobody Expected`,
            `60 Seconds Before Everything Changed — ${topicClean}`,
            `${topicClean} (Full Story Breakdown)`,
          ],
      badgeSuggestion: dur.sceneCount === 12 ? "FULL STORY" : "EP-01",
      characterBible,
      scenes,
      posterPrompt: `${input.stylePreset} key art movie poster for "${topicClean}", ${leadChar.name} (${leadChar.visualTraits}, ${leadChar.clothing}) alongside ${allyChar.name} (${allyChar.clothing}), dramatic rim lighting, deep atmospheric contrast, clean title space, ${framing}`,
    };
  }

  // "social" mode
  if (isMy) {
    return {
      hook: `ဒီဇာတ်ကားရဲ့ နောက်ဆုံးအခန်းကို မကြည့်ရသေးရင် Scroll မကျော်သွားပါနဲ့ — "${topicClean}"!`,
      postBody: `🎬 "${topicClean}" (${input.stylePreset})\n\nအစကတော့ သာမန်ဇာတ်လမ်းလေးလို့ ထင်ရပေမယ့် အလယ်ပိုင်းရောက်တာနဲ့ လုံးဝမထင်မှတ်ထားတဲ့ Twist ကြီးတွေ ဆက်တိုက်ပေါ်လာတာပါ။\n\n👉 သင်သာဆိုရင် ဘယ်လိုရွေးချယ်မလဲ? Comment မှာ ပြောပြသွားပါဦး!`,
      narrationScript: `မင်္ဂလာပါ ခင်ဗျာ — ဒီနေ့ပြောပြပေးချင်တဲ့ ဇာတ်လမ်းလေးကတော့ "${topicClean}" ပဲ ဖြစ်ပါတယ်။ အစပိုင်းမှာ အေးအေးဆေးဆေး စတင်ခဲ့ပေမယ့် အချိန်ကြာလာတာနဲ့အမျှ မထင်မှတ်ထားတဲ့ လျှို့ဝှက်ချက်တစ်ခု ပေါ်ထွက်လာပါတယ်။ နောက်ဆုံးမှာ ဘယ်လိုအဆုံးသတ်သွားမလဲဆိုတာ အဆုံးထိ နားထောင်ကြည့်လိုက်ရအောင်!`,
      hashtags: [
        "#MovieRecapMyanmar",
        "#BurmeseRecap",
        "#StoryTimeMM",
        "#TikTokMyanmar",
        "#ViralRecap",
        "#ALICERecap",
      ],
      companionImagePrompt: `High-contrast cinematic dramatic scene capturing "${topicClean}", emotional expression, glowing rim light, deep shadows, space for Burmese thumbnail headline, ${framing}`,
      thumbnailTitle: `${topicClean} — မထင်မှတ်ထားတဲ့ Twist!`,
    };
  }

  return {
    hook: `Wait until the final 10 seconds of "${topicClean}" — nobody saw this twist coming!`,
    postBody: `🎬 ${topicClean} (${input.stylePreset})\n\nAt first everything looks completely ordinary, until one overlooked clue changes every character's fate in seconds.\n\nWatch the full breakdown below and drop your theory in the comments!`,
    narrationScript: `If you blinked during the opening scene of ${topicClean}, you missed the biggest clue in the whole story. At first, every character seems to follow the exact same routine—until one unexpected choice turns their entire world upside down. Here is how the twist unfolds in sixty seconds.`,
    hashtags: [
      "#MovieRecap",
      "#PlotTwist",
      "#Storytelling",
      "#ReelsViral",
      "#TikTokRecap",
      "#ALICERecap",
    ],
    companionImagePrompt: `High-CTR dramatic key frame illustrating "${topicClean}", bold cinematic lighting, intense focal character expression, dark atmospheric background, ${framing}`,
    thumbnailTitle: `${topicClean} — THE FINAL TWIST`,
  };
}

export function parseCreatorGeminiJson(
  mode: CreatorMode,
  rawText: string,
  fallback: StoryCreatorOutput | SocialCreatorOutput,
): StoryCreatorOutput | SocialCreatorOutput {
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");

  try {
    const parsed = JSON.parse(stripped) as unknown;
    if (mode === "story") {
      const checked = storyCreatorOutputSchema.safeParse(parsed);
      if (checked.success) return checked.data;
    } else {
      const checked = socialCreatorOutputSchema.safeParse(parsed);
      if (checked.success) return checked.data;
    }
  } catch {
    // Fall back safely if model returns malformed JSON
  }
  return fallback;
}

export function extractNarrationForStudio(
  mode: CreatorMode,
  output: StoryCreatorOutput | SocialCreatorOutput,
): string {
  if (mode === "social") {
    const s = output as SocialCreatorOutput;
    return [s.hook, s.narrationScript].filter(Boolean).join("\n\n");
  }
  const st = output as StoryCreatorOutput;
  return st.scenes.map((sc) => sc.narration).join("\n");
}

export function formatCreatorMarkdown(
  mode: CreatorMode,
  output: StoryCreatorOutput | SocialCreatorOutput,
  meta: { topic: string; stylePreset: string; aspectRatio: CreatorAspectRatio },
): string {
  if (mode === "social") {
    const s = output as SocialCreatorOutput;
    return [
      `# ${s.thumbnailTitle}`,
      `- Topic: ${meta.topic}`,
      `- Style: ${meta.stylePreset} · Ratio: ${meta.aspectRatio}`,
      "",
      "## Hook",
      s.hook,
      "",
      "## Facebook / Social Post",
      s.postBody,
      "",
      "## Spoken Narration Script",
      s.narrationScript,
      "",
      "## Hashtags",
      s.hashtags.join(" "),
      "",
      "## Companion Image Prompt",
      s.companionImagePrompt,
    ].join("\n");
  }

  const st = output as StoryCreatorOutput;
  const lines = [
    `# ${st.titles[0] ?? meta.topic}`,
    `- Badge: ${st.badgeSuggestion} · Style: ${meta.stylePreset} · Ratio: ${meta.aspectRatio}`,
    "",
    "## Suggested Titles",
    ...st.titles.map((t) => `- ${t}`),
    "",
    "## Character Bible",
    ...st.characterBible.map(
      (c) => `- **${c.name}** (${c.role}): ${c.visualTraits}. Wearing: ${c.clothing}.`,
    ),
    "",
    "## Storyboard Scenes",
  ];
  for (const sc of st.scenes) {
    lines.push(
      `### Scene ${sc.sceneNumber} (${sc.durationSec}s)`,
      `- **Narration:** ${sc.narration}`,
      `- **Image Prompt:** ${sc.imagePrompt}`,
      `- **Motion Prompt:** ${sc.motionPrompt}`,
      "",
    );
  }
  lines.push("## Poster Prompt", st.posterPrompt);
  return lines.join("\n");
}
