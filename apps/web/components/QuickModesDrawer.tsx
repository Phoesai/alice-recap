"use client";

import { useEffect, useState, type ComponentType } from "react";
import type { Locale } from "@alice/core/i18n";
import { translate } from "@/lib/i18n";
import { IconExternalLink, IconFilm, IconImage, IconLayers, IconMic, IconScissors, IconSparkles, IconSubtitles } from "./Icons";

type QuickIcon = ComponentType<{ className?: string }>;
type ModeCard = { id: string; href: string; icon: QuickIcon; badge: string; enTitle: string; myTitle: string; enDescription: string; myDescription: string };
type UtilityCard = { id: string; href: string; icon: QuickIcon; titleKey: string; descriptionKey: string; badgeKey: string };

const MODE_CARDS: readonly ModeCard[] = [
  { id: "subtitle", href: "/studio?mode=SUBTITLE", icon: IconSubtitles, badge: "SUBTITLE · SRT", enTitle: "Subtitle Only", myTitle: "စာတန်းထိုး သီးသန့်", enDescription: "Keep original video and audio; create Burmese or English SRT and burned-in captions.", myDescription: "မူရင်းဗီဒီယိုနှင့် အသံကို ထိန်းထားပြီး မြန်မာ/အင်္ဂလိပ် SRT နှင့် စာတန်းများ ဖန်တီးပါ။" },
  { id: "ai", href: "/studio?mode=AI", icon: IconSparkles, badge: "AI · RECAP → RECAP", enTitle: "Recap to Recap", myTitle: "AI Recap ဘာသာပြန် + အသံ", enDescription: "Translate an existing short recap and narrate it with a natural Burmese voice.", myDescription: "ရှိပြီးသား Recap ဗီဒီယိုကို ဘာသာပြန်ပြီး သဘာဝကျသော မြန်မာအသံဖြင့် ပြန်လည်ပြောပါ။" },
  { id: "pro", href: "/studio?mode=PRO", icon: IconFilm, badge: "PRO · ORIGINAL → RECAP", enTitle: "Original to Recap", myTitle: "ဇာတ်ကားအရှည်မှ Recap", enDescription: "Analyze the full movie, select scenes, and build a narrated recap.", myDescription: "ဇာတ်ကားအပြည့်ကို ခွဲခြမ်းစိတ်ဖြာ၊ ဇာတ်ဝင်ခန်းရွေးပြီး အသံပါ Recap ဖန်တီးပါ။" },
  { id: "dubbing", href: "/studio?mode=DUBBING", icon: IconMic, badge: "DUBBING · 14-VOICE", enTitle: "Dubbing Only", myTitle: "အသံသွင်း သီးသန့် / Smart Dub", enDescription: "Assign a 14-character cast and sync translated dialogue line by line.", myDescription: "ဇာတ်ကောင်အသံ ၁၄ ခု ရွေးပြီး ဘာသာပြန်စကားပြောကို တစ်ကြောင်းချင်း အချိန်ကိုက်ပါ။" },
  { id: "collage", href: "/studio?mode=PRO&preset=collage_3stack", icon: IconLayers, badge: "PRO · VIRAL PRESET · 9:16", enTitle: "3-Stack Viral Collage", myTitle: "၃ ထပ် Viral TikTok/Reels", enDescription: "Launch a vertical stack with Burmese hook, B&W scene, and main clip.", myDescription: "မြန်မာ Hook အပေါ်၊ အဖြူအမည်းဇာတ်ဝင်ခန်းအလယ်၊ မူရင်းကလစ်အောက်ထားသော 9:16 ပုံစံ။" },
];

const UTILITY_CARDS: readonly UtilityCard[] = [
  { id: "splitter", href: "/splitter", icon: IconScissors, titleKey: "quickModes.utility.splitter", descriptionKey: "quickModes.utility.splitterDesc", badgeKey: "quickModes.utility.fast" },
  { id: "web", href: "/web", icon: IconExternalLink, titleKey: "quickModes.utility.webBridge", descriptionKey: "quickModes.utility.webBridgeDesc", badgeKey: "quickModes.utility.bridge" },
  { id: "voice", href: "/tools/voice", icon: IconMic, titleKey: "quickModes.utility.voice", descriptionKey: "quickModes.utility.voiceDesc", badgeKey: "quickModes.utility.tts" },
  { id: "thumbnail", href: "/thumbnail", icon: IconImage, titleKey: "quickModes.utility.thumbnail", descriptionKey: "quickModes.utility.thumbnailDesc", badgeKey: "quickModes.utility.design" },
  { id: "creator", href: "/creator", icon: IconSparkles, titleKey: "quickModes.utility.creator", descriptionKey: "quickModes.utility.creatorDesc", badgeKey: "quickModes.utility.ai" },
];

export function QuickModesDrawer({ open, onClose, locale }: { open: boolean; onClose: () => void; locale: Locale }) {
  const [tab, setTab] = useState<"modes" | "tools">("modes");
  const t = (key: string) => translate(locale, key);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/65 backdrop-blur-sm md:items-stretch md:justify-end" data-testid="quick-modes-backdrop">
      <button type="button" aria-label={t("quickModes.close")} onClick={onClose} className="absolute inset-0 cursor-default" />
      <aside role="dialog" aria-modal="true" aria-labelledby="quick-modes-title" data-testid="quick-modes-drawer" className="alice-menu-surface relative z-10 flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-3xl border md:my-3 md:mr-3 md:h-[calc(100vh-1.5rem)] md:max-h-none md:w-[min(100%,46rem)] md:rounded-3xl">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 id="quick-modes-title" className="text-lg font-bold text-brand-foreground">{t("quickModes.title")}</h2>
            <p className="mt-1 text-xs text-brand-muted">{t("quickModes.subtitle")}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={t("quickModes.close")} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/15 text-brand-muted hover:text-brand-foreground">×</button>
        </header>
        <div role="tablist" aria-label={t("quickModes.tabsLabel")} className="flex shrink-0 gap-2 border-b border-white/10 px-4 py-3 sm:px-6">
          <button type="button" role="tab" aria-selected={tab === "modes"} onClick={() => setTab("modes")} className={`rounded-xl border px-3 py-2 text-xs font-semibold ${tab === "modes" ? "border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 text-brand-foreground" : "border-white/10 text-brand-muted"}`} data-testid="quick-modes-tab">{t("quickModes.workflowTab")}</button>
          <button type="button" role="tab" aria-selected={tab === "tools"} onClick={() => setTab("tools")} className={`rounded-xl border px-3 py-2 text-xs font-semibold ${tab === "tools" ? "border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 text-brand-foreground" : "border-white/10 text-brand-muted"}`} data-testid="quick-tools-tab">{t("quickModes.utilitiesTab")}</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          {tab === "modes" ? (
            <div role="tabpanel" className="grid gap-3 sm:grid-cols-2">
              {MODE_CARDS.map(({ id, href, icon: Icon, badge, enTitle, myTitle, enDescription, myDescription }) => (
                <a key={id} href={href} onClick={onClose} data-testid={`quick-mode-${id}`} className="group flex min-h-[176px] min-w-0 flex-col justify-between rounded-2xl border border-white/10 bg-[var(--alice-surface-raised)] p-4 transition hover:border-[var(--alice-primary)]/45 hover:bg-[var(--alice-primary)]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--alice-primary)]">
                  <div className="flex items-start justify-between gap-2">
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--alice-primary)]/35 bg-[var(--alice-primary)]/10 text-[var(--alice-link)]"><Icon className="h-5 w-5" /></span>
                    <span className="rounded-full border border-white/10 bg-black/10 px-2 py-1 text-[9px] font-bold tracking-wide text-brand-muted">{badge}</span>
                  </div>
                  <div className="mt-3 min-w-0">
                    <h3 className="text-sm font-semibold text-brand-foreground">{enTitle}<span className="mx-1.5 text-brand-muted">·</span><span>{myTitle}</span></h3>
                    <p className="mt-1 text-[11px] leading-relaxed text-brand-muted">EN · {enDescription}</p>
                    <p lang="my" className="mt-1 text-[11px] leading-relaxed text-brand-muted">မြန်မာ · {myDescription}</p>
                  </div>
                  <span className="mt-2 text-[11px] font-semibold text-[var(--alice-link)]">{t("quickModes.launch")} →</span>
                </a>
              ))}
            </div>
          ) : (
            <div role="tabpanel" className="grid gap-3 sm:grid-cols-2">
              {UTILITY_CARDS.map(({ id, href, icon: Icon, titleKey, descriptionKey, badgeKey }) => (
                <a key={id} href={href} onClick={onClose} data-testid={`quick-tool-${id}`} className="group flex min-h-[120px] min-w-0 items-start gap-3 rounded-2xl border border-white/10 bg-[var(--alice-surface-raised)] p-4 transition hover:border-[var(--alice-primary)]/45 hover:bg-[var(--alice-primary)]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--alice-primary)]">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--alice-primary)]/35 bg-[var(--alice-primary)]/10 text-[var(--alice-link)]"><Icon className="h-5 w-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center justify-between gap-1"><strong className="text-sm text-brand-foreground">{t(titleKey)}</strong><span className="rounded-full border border-white/10 px-2 py-0.5 text-[9px] font-bold text-brand-muted">{t(badgeKey)}</span></span>
                    <span className="mt-1 block text-[11px] leading-relaxed text-brand-muted">{t(descriptionKey)}</span>
                  </span>
                </a>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
