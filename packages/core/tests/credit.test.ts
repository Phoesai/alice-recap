import { describe, expect, it } from "vitest";
import {
  checkJobAdmission,
  creditsForJob,
  isAdminEmail,
  isUnlimitedAdmin,
  minutesForCredits,
} from "../src/credit.js";

describe("creditsForJob", () => {
  it("charges 1 credit per started minute", () => {
    expect(creditsForJob(600, "AI")).toBe(10);
    expect(creditsForJob(601, "AI")).toBe(11);
    expect(creditsForJob(1, "AI")).toBe(1);
  });
  it("halves the cost for SUBTITLE", () => {
    expect(creditsForJob(600, "SUBTITLE")).toBe(5);
    expect(creditsForJob(60, "SUBTITLE")).toBe(1);
  });
  it("charges nothing in MANUAL mode", () => {
    expect(creditsForJob(600, "MANUAL")).toBe(0);
  });
  it("rejects invalid durations", () => {
    expect(() => creditsForJob(0, "AI")).toThrow(RangeError);
    expect(() => creditsForJob(Number.NaN, "AI")).toThrow(RangeError);
  });
});

describe("minutesForCredits", () => {
  it("converts a balance into minutes", () => {
    expect(minutesForCredits(30)).toBe(30);
    expect(minutesForCredits(10, 80)).toBe(0);
    expect(minutesForCredits(800, 80)).toBe(10);
  });
});

describe("checkJobAdmission", () => {
  const base = {
    credits: 100,
    cost: 10,
    planId: "standard",
    dailyJobsCount: 0,
    freeJobsPerDay: 3,
    concurrentJobs: 0,
    maxConcurrentJobs: 2,
    mode: "AI" as const,
  };

  it("lets a paid user with credits through", () => {
    expect(checkJobAdmission(base)).toEqual({ ok: true });
  });
  it("blocks when credits are short", () => {
    const r = checkJobAdmission({ ...base, credits: 5 });
    expect(r).toMatchObject({ ok: false, code: "INSUFFICIENT_CREDITS" });
  });
  it("blocks beyond the concurrency limit", () => {
    const r = checkJobAdmission({ ...base, concurrentJobs: 2 });
    expect(r).toMatchObject({ ok: false, code: "TOO_MANY_JOBS" });
  });
  it("free plan keeps managed cloud jobs locked without BYOK, but allows validated BYOK workflow modes", () => {
    expect(checkJobAdmission({ ...base, planId: "free" })).toMatchObject({ ok: false, code: "PLAN_MANUAL_ONLY" });
    expect(checkJobAdmission({ ...base, planId: "free", byok: true, cost: 0 })).toEqual({ ok: true });
  });
  it("free plan respects the daily job cap", () => {
    const r = checkJobAdmission({ ...base, planId: "free", mode: "MANUAL", dailyJobsCount: 3 });
    expect(r).toMatchObject({ ok: false, code: "DAILY_LIMIT_REACHED" });
  });
  it("ADMIN accounts bypass credits, plan lock, daily quota, and concurrency caps", () => {
    const r = checkJobAdmission({
      role: "ADMIN",
      credits: 0,
      cost: 500,
      planId: "free",
      dailyJobsCount: 99,
      freeJobsPerDay: 3,
      concurrentJobs: 50,
      maxConcurrentJobs: 2,
      mode: "PRO",
    });
    expect(r).toEqual({ ok: true });
    expect(isAdminEmail("Starex9848@gmail.com")).toBe(false);
    expect(isAdminEmail("phoesai999@gmail.com")).toBe(false);
    expect(isAdminEmail(" Admin@Example.com ", "admin@example.com;other@example.com")).toBe(true);
    expect(isAdminEmail("random@example.com")).toBe(false);
    expect(isUnlimitedAdmin({ role: "ADMIN" })).toBe(true);
    expect(isUnlimitedAdmin({ role: "USER" })).toBe(false);
  });
});
