"use client";

import { useEffect } from "react";

export function FunnelPing({ step, path }: { step: "visit" | "plan_view"; path?: string }) {
  useEffect(() => {
    void fetch("/api/funnel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step, path }),
    }).catch(() => {});
  }, [step, path]);

  return null;
}
