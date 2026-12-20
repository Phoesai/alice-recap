export type StudioModeId = "SUBTITLE" | "DUBBING" | "PRO" | "MANUAL";

export type NarrativePovId = "third_person" | "first_person" | "multi_character";

export type StudioModeDefinition = {
  id: StudioModeId;
  labelEn: string;
  labelMy: string;
  shortDescEn: string;
  shortDescMy: string;
  supportsPov: boolean;
  supportsSubtitleBurnInToggle: boolean;
};

export const STUDIO_MODES: StudioModeDefinition[] = [
  {
    id: "SUBTITLE",
    labelEn: "Subtitle",
    labelMy: "စာတန်းထိုး",
    shortDescEn: "Translate & export .srt or burn-in subtitles",
    shortDescMy: "ဘာသာပြန်ပြီး .srt ထုတ်ရန် သို့မဟုတ် ဗီဒီယိုပေါ်တင်ရန်",
    supportsPov: false,
    supportsSubtitleBurnInToggle: true,
  },
  {
    id: "DUBBING",
    labelEn: "Voiceover",
    labelMy: "အသံသွင်း",
    shortDescEn: "Full original timeline + Burmese voiceover",
    shortDescMy: "မူရင်းအချိန်အတိုင်း မြန်မာအသံထည့်ရန်",
    supportsPov: true,
    supportsSubtitleBurnInToggle: true,
  },
  {
    id: "PRO",
    labelEn: "Recap",
    labelMy: "အနှစ်ချုပ် (Recap)",
    shortDescEn: "Condensed video + AI script + voiceover",
    shortDescMy: "အနှစ်ချုပ်ဖြတ်ဆက် + ဇာတ်ညွှန်း + အသံထည့်ရန်",
    supportsPov: true,
    supportsSubtitleBurnInToggle: true,
  },
  {
    id: "MANUAL",
    labelEn: "Manual / Quick Editor",
    labelMy: "လက်တင် / အမြန်တည်းဖြတ်",
    shortDescEn: "Mix local .srt, voiceover & video without AI quota",
    shortDescMy: "AI quota မကုန်ဘဲ စာတန်း၊ အသံ၊ ဗီဒီယို ပေါင်းထုတ်ရန်",
    supportsPov: false,
    supportsSubtitleBurnInToggle: true,
  },
];

export const NARRATIVE_POVS: Array<{
  id: NarrativePovId;
  labelEn: string;
  labelMy: string;
}> = [
  {
    id: "third_person",
    labelEn: "Third Person (Narrator)",
    labelMy: "တတိယလူ (ဇာတ်ကြောင်းပြောသူ)",
  },
  {
    id: "first_person",
    labelEn: "First Person",
    labelMy: "ပထမလူ (ကိုယ်တွေ့ပြော)",
  },
  {
    id: "multi_character",
    labelEn: "Multi-Character",
    labelMy: "ဇာတ်ကောင်စုံ",
  },
];

export type VoiceoverStepId = "script" | "voice" | "audio" | "render";

export const VOICEOVER_STEPPER: Array<{
  id: VoiceoverStepId;
  step: number;
  labelEn: string;
  labelMy: string;
}> = [
  { id: "script", step: 1, labelEn: "Script", labelMy: "ဇာတ်ညွှန်း" },
  { id: "voice", step: 2, labelEn: "Voice", labelMy: "အသံ" },
  { id: "audio", step: 3, labelEn: "Audio", labelMy: "အသံဖိုင်" },
  { id: "render", step: 4, labelEn: "Render", labelMy: "ထုတ်ယူရန်" },
];

export type SettingsHubGroupId = "ai" | "preferences" | "system";

export type SettingsHubItem = {
  id: string;
  labelEn: string;
  labelMy: string;
};

export const SETTINGS_HUB_GROUPS: Array<{
  id: SettingsHubGroupId;
  titleEn: string;
  titleMy: string;
  items: SettingsHubItem[];
}> = [
  {
    id: "ai",
    titleEn: "AI Configuration",
    titleMy: "AI ဆက်တင်များ",
    items: [
      { id: "providers", labelEn: "AI Providers", labelMy: "AI Providers" },
      { id: "api-keys", labelEn: "API Key Management", labelMy: "API Key စီမံခန့်ခွဲမှု" },
      { id: "voice-tts", labelEn: "Voice & TTS", labelMy: "အသံနှင့် TTS" },
    ],
  },
  {
    id: "preferences",
    titleEn: "Preferences",
    titleMy: "အသွင်အပြင်နှင့် သိမ်းဆည်းမှု",
    items: [
      { id: "appearance-language", labelEn: "Appearance & Language", labelMy: "Theme နှင့် ဘာသာစကား" },
      { id: "storage-fonts", labelEn: "Storage & Fonts", labelMy: "သိမ်းဆည်းမှုနှင့် ဖောင့်များ" },
    ],
  },
  {
    id: "system",
    titleEn: "System, Account & Support",
    titleMy: "လိုင်စင်နှင့် အကူအညီ",
    items: [
      { id: "license-devices", labelEn: "License & Devices", labelMy: "လိုင်စင်နှင့် စက်ပစ္စည်းများ" },
      { id: "updates-engine", labelEn: "Updates & Engine", labelMy: "အပ်ဒိတ်နှင့် အင်ဂျင်" },
      { id: "support-legal", labelEn: "Support & Legal", labelMy: "အကူအညီနှင့် စည်းမျဉ်းများ" },
    ],
  },
];

export const BOTTOM_NAV_TABS = [
  { id: "home", labelEn: "Home", labelMy: "ပင်မ" },
  { id: "projects", labelEn: "Projects", labelMy: "ပရောဂျက်များ" },
  { id: "settings", labelEn: "Settings", labelMy: "ဆက်တင်" },
] as const;
