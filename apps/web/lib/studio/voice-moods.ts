export const VOICE_MOOD_PRESETS = [
  {
    id: "recap-male",
    label: "Recap အမျိုးသား",
    description: "Thiha · balanced authoritative storytelling",
    voiceId: "my-thiha",
    ttsRate: 1,
    ttsPitch: 0,
    rateLabel: "0%",
    pitchLabel: "0Hz",
  },
  {
    id: "fast-recap-female",
    label: "Fast Recap အမျိုးသမီး",
    description: "Nilar · crisp TikTok / Shorts pacing",
    voiceId: "my-nilar",
    ttsRate: 1.12,
    ttsPitch: 2,
    rateLabel: "+12%",
    pitchLabel: "+2Hz",
  },
  {
    id: "suspense-male",
    label: "Suspense သည်းထိတ်ရင်ဖို",
    description: "Thiha · tense, deeper thriller narration",
    voiceId: "my-thiha",
    ttsRate: 0.96,
    ttsPitch: -4,
    rateLabel: "-4%",
    pitchLabel: "-4Hz",
  },
  {
    id: "documentary-male",
    label: "Documentary မှတ်တမ်း",
    description: "Thiha · steady documentary cadence",
    voiceId: "my-thiha",
    ttsRate: 0.98,
    ttsPitch: -2,
    rateLabel: "-2%",
    pitchLabel: "-2Hz",
  },
  {
    id: "drama-female",
    label: "Drama ခံစားချက်",
    description: "Nilar · expressive emotional storytelling",
    voiceId: "my-nilar",
    ttsRate: 0.97,
    ttsPitch: 1,
    rateLabel: "-3%",
    pitchLabel: "+1Hz",
  },
] as const;

export type VoiceMoodPresetId = (typeof VOICE_MOOD_PRESETS)[number]["id"];
export type VoiceMoodPreset = (typeof VOICE_MOOD_PRESETS)[number];

export function getVoiceMoodPreset(id: string | null | undefined): VoiceMoodPreset | undefined {
  return VOICE_MOOD_PRESETS.find((preset) => preset.id === id);
}
