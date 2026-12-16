import { randomUUID } from "node:crypto";

export type MockUser = {
  id: string;
  email: string;
  emailVerified: Date | null;
  passwordHash: string | null;
  name: string | null;
  avatarUrl: string | null;
  role: "USER" | "ADMIN";
  planId: string;
  planSince: Date | null;
  credits: number;
  banned: boolean;
  beta: boolean;
  locale: string;
  prefs: Record<string, unknown>;
  deviceId: string | null;
  deviceFp: string | null;
  signupIp: string | null;
  dailyJobsDate: Date | null;
  dailyJobsCount: number;
  licenseStatus: "PENDING" | "ACTIVE" | "EXPIRED" | "SUSPENDED";
  licensePlan: "NONE" | "PASS_30D" | "LIFETIME";
  licenseExpiresAt: Date | null;
  registeredDevices: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export type MockSession = {
  id: string;
  userId: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: Date;
  expiresAt: Date;
};

export type MockPlan = {
  id: string;
  credits: number;
  priceMmk: number;
  priceThb: number;
  priceUsd: number;
  maxLenMin: number;
  priority: boolean;
  popular: boolean;
  manualOnly: boolean;
  perDay: number | null;
  active: boolean;
  sort: number;
};

export type MockJob = {
  id: string;
  userId: string;
  mode: string;
  status: string;
  stage: string;
  progress: number;
  sourceKind: string;
  sourceName: string | null;
  sourceSize: bigint | null;
  sourceReceived: bigint;
  sourceSeconds: number | null;
  sourcePath: string | null;
  sourceUrl: string | null;
  sourceLang: string | null;
  lang: string;
  voiceId: string | null;
  fontId: string | null;
  look: unknown;
  script: unknown;
  outputPath: string | null;
  outputBytes: bigint | null;
  srtPath: string | null;
  thumbPath: string | null;
  postKitPath: string | null;
  creditsHeld: number;
  creditsCharged: number;
  engine: string | null;
  renderPath: string | null;
  outputSeconds: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  expiresAt: Date | null;
};

export type MockLedgerEntry = {
  id: string;
  userId: string;
  type: string;
  amount: number;
  balanceAfter: number;
  jobId: string | null;
  orderId: string | null;
  idempotencyKey: string;
  note: string | null;
  adminTest: boolean;
  createdAt: Date;
};

export type MockOrder = {
  id: string;
  userId: string;
  planId: string;
  amountMmk: number;
  amountThb: number;
  currency: string;
  amountMinor: number;
  method: "KPAY" | "AYAPAY" | "MMQR" | "WAVEPAY" | "STRIPE";
  reference: string | null;
  senderName: string | null;
  senderPhone: string | null;
  proofPath: string | null;
  stripeSessionId: string | null;
  status: "PENDING" | "PROOF_UPLOADED" | "APPROVED" | "REJECTED" | "EXPIRED";
  resolvedBy: string | null;
  resolvedAt: Date | null;
  note: string | null;
  createdAt: Date;
};

export type MockJobEvent = {
  id: string;
  jobId: string;
  stage: string | null;
  status: string | null;
  level: string;
  message: string | null;
  meta: unknown;
  at: Date;
};

export type MockFunnelEvent = {
  id: string;
  userId: string | null;
  anonId: string | null;
  step: string;
  meta: unknown;
  at: Date;
};

export type MockUserKey = {
  id: string;
  userId: string;
  provider: string;
  cipherText: string;
  last4: string;
  lastTestedAt: Date | null;
  createdAt: Date;
};

export type MockUserMediaCookie = {
  id: string;
  userId: string;
  platform: string;
  encryptedValue: string;
  createdAt: Date;
  updatedAt: Date;
};

export type MockUserVoiceProfile = {
  id: string;
  userId: string;
  name: string;
  gender: string;
  provider: string;
  externalVoiceId: string;
  sampleAudioUrl: string | null;
  createdAt: Date;
};

function matchesJobWhere(
  job: MockJob,
  where?: {
    id?: string | { in?: string[] };
    userId?: string | { in?: string[] };
    status?: string | { in?: string[]; notIn?: string[] };
    mode?: string;
    createdAt?: { gte?: Date };
    updatedAt?: Date;
  },
): boolean {
  if (!where) return true;
  if (where.id) {
    if (typeof where.id === "string") {
      if (job.id !== where.id) return false;
    } else if (where.id.in && !where.id.in.includes(job.id)) {
      return false;
    }
  }
  if (where.userId) {
    if (typeof where.userId === "string") {
      if (job.userId !== where.userId) return false;
    } else if (where.userId.in && !where.userId.in.includes(job.userId)) {
      return false;
    }
  }
  if (where.mode && job.mode !== where.mode) return false;
  if (where.updatedAt && job.updatedAt.getTime() !== where.updatedAt.getTime()) return false;
  if (where.createdAt?.gte && job.createdAt < where.createdAt.gte) return false;
  if (where.status) {
    if (typeof where.status === "string") {
      if (job.status !== where.status) return false;
    } else {
      if (where.status.in && !where.status.in.includes(job.status)) return false;
      if (where.status.notIn && where.status.notIn.includes(job.status)) return false;
    }
  }
  return true;
}

function matchesOrderWhere(
  order: MockOrder,
  where?: {
    id?: string;
    userId?: string;
    status?: string | { in?: string[]; notIn?: string[] };
  },
): boolean {
  if (!where) return true;
  if (where.id && order.id !== where.id) return false;
  if (where.userId && order.userId !== where.userId) return false;
  if (where.status) {
    if (typeof where.status === "string") {
      if (order.status !== where.status) return false;
    } else {
      if (where.status.in && !where.status.in.includes(order.status)) return false;
      if (where.status.notIn && where.status.notIn.includes(order.status)) return false;
    }
  }
  return true;
}

function applyNumericUpdate(
  current: number,
  patch: number | { increment?: number; decrement?: number } | undefined,
): number {
  if (patch === undefined) return current;
  if (typeof patch === "number") return patch;
  let next = current;
  if (typeof patch.increment === "number") next += patch.increment;
  if (typeof patch.decrement === "number") next -= patch.decrement;
  return next;
}

function defaultPlans(): Map<string, MockPlan> {
  return new Map<string, MockPlan>([
    [
      "free",
      {
        id: "free",
        credits: 0,
        priceMmk: 0,
        priceThb: 0,
        priceUsd: 0,
        maxLenMin: 10,
        priority: false,
        popular: false,
        manualOnly: true,
        perDay: 3,
        active: true,
        sort: 0,
      },
    ],
    [
      "starter",
      {
        id: "starter",
        credits: 30,
        priceMmk: 5000,
        priceThb: 70,
        priceUsd: 2,
        maxLenMin: 15,
        priority: false,
        popular: false,
        manualOnly: false,
        perDay: null,
        active: true,
        sort: 1,
      },
    ],
    [
      "standard",
      {
        id: "standard",
        credits: 90,
        priceMmk: 12000,
        priceThb: 170,
        priceUsd: 5,
        maxLenMin: 15,
        priority: false,
        popular: true,
        manualOnly: false,
        perDay: null,
        active: true,
        sort: 2,
      },
    ],
    [
      "studio",
      {
        id: "studio",
        credits: 240,
        priceMmk: 28000,
        priceThb: 390,
        priceUsd: 11,
        maxLenMin: 15,
        priority: true,
        popular: false,
        manualOnly: false,
        perDay: null,
        active: true,
        sort: 3,
      },
    ],
  ]);
}

export function createMockPrisma() {
  const users = new Map<string, MockUser>();
  const sessions = new Map<string, MockSession>();
  const jobs = new Map<string, MockJob>();
  const jobEvents: MockJobEvent[] = [];
  const ledgerEntries = new Map<string, MockLedgerEntry>();
  const orders = new Map<string, MockOrder>();
  let plans = defaultPlans();
  const settings = new Map<string, { key: string; value: unknown; updatedAt: Date }>([
    ["maintenance", { key: "maintenance", value: { on: false, message: "" }, updatedAt: new Date() }],
  ]);
  const funnelEvents: MockFunnelEvent[] = [];
  const userKeys = new Map<string, MockUserKey>();
  const userMediaCookies = new Map<string, MockUserMediaCookie>();
  const userVoiceProfiles = new Map<string, MockUserVoiceProfile>();

  const prisma = {
    __store: {
      users,
      sessions,
      jobs,
      jobEvents,
      ledgerEntries,
      orders,
      plans,
      settings,
      funnelEvents,
      userKeys,
      userMediaCookies,
      userVoiceProfiles,
    },
    __reset() {
      users.clear();
      sessions.clear();
      jobs.clear();
      jobEvents.length = 0;
      ledgerEntries.clear();
      orders.clear();
      plans = defaultPlans();
      settings.clear();
      settings.set("maintenance", {
        key: "maintenance",
        value: { on: false, message: "" },
        updatedAt: new Date(),
      });
      funnelEvents.length = 0;
      userKeys.clear();
      userMediaCookies.clear();
      userVoiceProfiles.clear();
    },
    async $transaction<T>(fn: (tx: typeof prisma) => Promise<T>): Promise<T> {
      return fn(prisma);
    },
    user: {
      async findUnique({ where }: { where: { id?: string; email?: string } }) {
        if (where.id) return users.get(where.id) ?? null;
        if (where.email) {
          for (const u of users.values()) {
            if (u.email === where.email) return u;
          }
        }
        return null;
      },
      async findMany({
        where,
        orderBy,
        skip,
        take,
      }: {
        where?: {
          id?: { in?: string[] };
          OR?: Array<{ email?: { contains?: string }; name?: { contains?: string } }>;
        };
        orderBy?: { createdAt?: "asc" | "desc" };
        skip?: number;
        take?: number;
      } = {}) {
        let list = [...users.values()];
        if (where?.id?.in) {
          const allowed = new Set(where.id.in);
          list = list.filter((u) => allowed.has(u.id));
        }
        const query =
          where?.OR?.[0]?.email?.contains?.toLowerCase() ??
          where?.OR?.[1]?.name?.contains?.toLowerCase() ??
          "";
        if (query) {
          list = list.filter(
            (u) =>
              u.email.toLowerCase().includes(query) ||
              (u.name ?? "").toLowerCase().includes(query),
          );
        }
        if (orderBy?.createdAt) {
          const dir = orderBy.createdAt === "asc" ? 1 : -1;
          list.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir);
        }
        const s = skip ?? 0;
        return take !== undefined ? list.slice(s, s + take) : list.slice(s);
      },
      async create({ data }: { data: Partial<MockUser> & { email: string } }) {
        for (const u of users.values()) {
          if (u.email === data.email) throw new Error("Unique constraint failed on email");
        }
        const now = new Date();
        const user: MockUser = {
          id: data.id ?? randomUUID(),
          email: data.email,
          emailVerified: data.emailVerified ?? null,
          passwordHash: data.passwordHash ?? null,
          name: data.name ?? null,
          avatarUrl: data.avatarUrl ?? null,
          role: data.role ?? "USER",
          planId: data.planId ?? "free",
          planSince: data.planSince ?? null,
          credits: data.credits ?? 0,
          banned: data.banned ?? false,
          beta: data.beta ?? false,
          locale: data.locale ?? "my",
          prefs: data.prefs ?? {},
          deviceId: data.deviceId ?? null,
          deviceFp: data.deviceFp ?? null,
          signupIp: data.signupIp ?? null,
          dailyJobsDate: data.dailyJobsDate ?? null,
          dailyJobsCount: data.dailyJobsCount ?? 0,
          licenseStatus: data.licenseStatus ?? "ACTIVE",
          licensePlan: data.licensePlan ?? "LIFETIME",
          licenseExpiresAt: data.licenseExpiresAt ?? null,
          registeredDevices: data.registeredDevices ?? [],
          createdAt: now,
          updatedAt: now,
        };
        users.set(user.id, user);
        return user;
      },
      async update({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const current = users.get(where.id);
        if (!current) throw new Error("User not found");
        const nextCredits = applyNumericUpdate(
          current.credits,
          data.credits as number | { increment?: number; decrement?: number } | undefined,
        );
        const nextDailyCount = applyNumericUpdate(
          current.dailyJobsCount,
          data.dailyJobsCount as number | { increment?: number; decrement?: number } | undefined,
        );
        const updated: MockUser = {
          ...current,
          ...(data as Partial<MockUser>),
          credits: nextCredits,
          dailyJobsCount: nextDailyCount,
          updatedAt: new Date(),
        };
        users.set(where.id, updated);
        return updated;
      },
      async updateMany({
        where,
        data,
      }: {
        where: { id?: string; credits?: { gte?: number } };
        data: Record<string, unknown>;
      }) {
        let count = 0;
        for (const [id, user] of users) {
          if (where.id && user.id !== where.id) continue;
          if (where.credits?.gte !== undefined && user.credits < where.credits.gte) continue;
          const nextCredits = applyNumericUpdate(
            user.credits,
            data.credits as number | { increment?: number; decrement?: number } | undefined,
          );
          users.set(id, { ...user, ...(data as Partial<MockUser>), credits: nextCredits, updatedAt: new Date() });
          count += 1;
        }
        return { count };
      },
      async count() {
        return users.size;
      },
    },
    session: {
      async findUnique({
        where,
        include,
      }: {
        where: { id: string };
        include?: { user?: boolean };
      }) {
        const s = sessions.get(where.id);
        if (!s) return null;
        if (include?.user) {
          const user = users.get(s.userId);
          if (!user) return null;
          return { ...s, user };
        }
        return s;
      },
      async findMany({
        where,
        include,
        orderBy,
        take,
      }: {
        where?: {
          userId?: string | { in?: string[] };
          expiresAt?: { gt?: Date };
        };
        include?: { user?: boolean };
        orderBy?: { createdAt?: "asc" | "desc" };
        take?: number;
      } = {}) {
        let list = [...sessions.values()].filter((s) => {
          if (where?.userId) {
            if (typeof where.userId === "string" && s.userId !== where.userId) return false;
            if (
              typeof where.userId === "object" &&
              where.userId.in &&
              !where.userId.in.includes(s.userId)
            ) {
              return false;
            }
          }
          if (where?.expiresAt?.gt && s.expiresAt <= where.expiresAt.gt) return false;
          return true;
        });
        if (orderBy?.createdAt) {
          const dir = orderBy.createdAt === "asc" ? 1 : -1;
          list.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir);
        }
        if (take !== undefined) {
          list = list.slice(0, take);
        }
        if (include?.user) {
          return list
            .map((s) => {
              const user = users.get(s.userId);
              return user ? { ...s, user } : null;
            })
            .filter(Boolean);
        }
        return list;
      },
      async create({ data }: { data: Omit<MockSession, "createdAt"> }) {
        if (!data || !data.id) throw new Error("session.create requires data.id");
        const s: MockSession = { ...data, createdAt: new Date() };
        sessions.set(s.id, s);
        return s;
      },
      async deleteMany({
        where,
      }: {
        where: { id?: string; userId?: string; NOT?: { id?: string } };
      }) {
        let count = 0;
        for (const [id, s] of sessions) {
          if (where.id && id !== where.id) continue;
          if (where.userId && s.userId !== where.userId) continue;
          if (where.NOT?.id && id === where.NOT.id) continue;
          sessions.delete(id);
          count += 1;
        }
        return { count };
      },
    },
    plan: {
      async findUnique({ where }: { where: { id: string } }) {
        return plans.get(where.id) ?? null;
      },
      async findMany({
        where,
        orderBy,
      }: {
        where?: { active?: boolean };
        orderBy?: { sort?: "asc" | "desc" };
      } = {}) {
        let items = [...plans.values()];
        if (where?.active !== undefined) {
          items = items.filter((p) => p.active === where.active);
        }
        if (orderBy?.sort) {
          const dir = orderBy.sort === "asc" ? 1 : -1;
          items.sort((a, b) => (a.sort - b.sort) * dir);
        }
        return items;
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { id: string };
        create: MockPlan;
        update: Partial<MockPlan>;
      }) {
        const existing = plans.get(where.id);
        const row = existing ? { ...existing, ...update } : { ...create };
        plans.set(where.id, row);
        return row;
      },
    },
    setting: {
      async findUnique({ where }: { where: { key: string } }) {
        return settings.get(where.key) ?? null;
      },
      async findMany({
        where,
        take,
      }: {
        where?: { key?: string | { startsWith?: string; in?: string[] } };
        take?: number;
      } = {}) {
        let items = [...settings.values()];
        if (where?.key !== undefined) {
          if (typeof where.key === "string") {
            items = items.filter((s) => s.key === where.key);
          } else {
            if (where.key.startsWith !== undefined) {
              const prefix = where.key.startsWith;
              items = items.filter((s) => s.key.startsWith(prefix));
            }
            if (where.key.in !== undefined) {
              const set = new Set(where.key.in);
              items = items.filter((s) => set.has(s.key));
            }
          }
        }
        return take !== undefined ? items.slice(0, take) : items;
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { key: string; value: unknown };
        update: { value: unknown };
      }) {
        const existing = settings.get(where.key);
        const row = existing
          ? { key: where.key, value: update.value, updatedAt: new Date() }
          : { key: create.key, value: create.value, updatedAt: new Date() };
        settings.set(where.key, row);
        return row;
      },
      async delete({ where }: { where: { key: string } }) {
        const cur = settings.get(where.key);
        if (!cur) throw new Error("Setting not found");
        settings.delete(where.key);
        return cur;
      },
      async deleteMany({
        where,
      }: {
        where?: { key?: string | { startsWith?: string; in?: string[] } };
      } = {}) {
        if (!where?.key) {
          const n = settings.size;
          settings.clear();
          return { count: n };
        }
        if (typeof where.key === "string") {
          return { count: settings.delete(where.key) ? 1 : 0 };
        }
        let count = 0;
        for (const key of [...settings.keys()]) {
          if (where.key.startsWith !== undefined && !key.startsWith(where.key.startsWith)) {
            continue;
          }
          if (where.key.in !== undefined && !where.key.in.includes(key)) {
            continue;
          }
          if (settings.delete(key)) count += 1;
        }
        return { count };
      },
    },
    job: {
      async create({ data }: { data: Partial<MockJob> & { userId: string; mode: string; status: string; sourceKind: string; lang: string } }) {
        const now = new Date();
        const row: MockJob = {
          id: data.id ?? `job_${randomUUID().slice(0, 12)}`,
          userId: data.userId,
          mode: data.mode,
          status: data.status,
          stage: data.stage ?? "UPLOAD",
          progress: data.progress ?? 0,
          sourceKind: data.sourceKind,
          sourceName: data.sourceName ?? null,
          sourceSize: data.sourceSize ?? null,
          sourceReceived: data.sourceReceived ?? BigInt(0),
          sourceSeconds: data.sourceSeconds ?? null,
          sourcePath: data.sourcePath ?? null,
          sourceUrl: data.sourceUrl ?? null,
          sourceLang: data.sourceLang ?? null,
          lang: data.lang,
          voiceId: data.voiceId ?? null,
          fontId: data.fontId ?? null,
          look: data.look ?? {},
          script: data.script ?? null,
          outputPath: data.outputPath ?? null,
          outputBytes: data.outputBytes ?? null,
          srtPath: data.srtPath ?? null,
          thumbPath: data.thumbPath ?? null,
          postKitPath: data.postKitPath ?? null,
          creditsHeld: data.creditsHeld ?? 0,
          creditsCharged: data.creditsCharged ?? 0,
          engine: data.engine ?? null,
          renderPath: data.renderPath ?? null,
          outputSeconds: data.outputSeconds ?? null,
          errorCode: data.errorCode ?? null,
          errorMessage: data.errorMessage ?? null,
          createdAt: data.createdAt ?? now,
          updatedAt: data.updatedAt ?? now,
          startedAt: data.startedAt ?? null,
          finishedAt: data.finishedAt ?? null,
          expiresAt: data.expiresAt ?? null,
        };
        jobs.set(row.id, row);
        return row;
      },
      async findUnique({ where }: { where: { id: string } }) {
        return jobs.get(where.id) ?? null;
      },
      async findMany({
        where,
        orderBy,
        skip,
        take,
      }: {
        where?: Parameters<typeof matchesJobWhere>[1];
        orderBy?: { createdAt?: "asc" | "desc" };
        skip?: number;
        take?: number;
      } = {}) {
        let items = [...jobs.values()].filter((j) => matchesJobWhere(j, where));
        if (orderBy?.createdAt) {
          const dir = orderBy.createdAt === "asc" ? 1 : -1;
          items.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir);
        }
        const start = skip ?? 0;
        const end = take !== undefined ? start + take : undefined;
        return items.slice(start, end);
      },
      async update({ where, data }: { where: { id: string }; data: Partial<MockJob> }) {
        const existing = jobs.get(where.id);
        if (!existing) throw new Error("Job not found");
        const updated: MockJob = { ...existing, ...data, updatedAt: new Date() };
        jobs.set(where.id, updated);
        return updated;
      },
      async updateMany({
        where,
        data,
      }: {
        where: Parameters<typeof matchesJobWhere>[1];
        data: Partial<MockJob>;
      }) {
        let count = 0;
        for (const [id, j] of jobs) {
          if (!matchesJobWhere(j, where)) continue;
          jobs.set(id, { ...j, ...data, updatedAt: new Date() });
          count += 1;
        }
        return { count };
      },
      async count({ where }: { where?: Parameters<typeof matchesJobWhere>[1] } = {}) {
        if (!where) return jobs.size;
        return [...jobs.values()].filter((j) => matchesJobWhere(j, where)).length;
      },
      async delete({ where }: { where: { id: string } }) {
        const existing = jobs.get(where.id);
        if (!existing) throw new Error("Job not found");
        jobs.delete(where.id);
        for (let i = jobEvents.length - 1; i >= 0; i -= 1) {
          if (jobEvents[i]?.jobId === where.id) jobEvents.splice(i, 1);
        }
        return existing;
      },
      async deleteMany({ where }: { where?: Parameters<typeof matchesJobWhere>[1] } = {}) {
        let count = 0;
        for (const [id, j] of [...jobs.entries()]) {
          if (where && !matchesJobWhere(j, where)) continue;
          jobs.delete(id);
          for (let i = jobEvents.length - 1; i >= 0; i -= 1) {
            if (jobEvents[i]?.jobId === id) jobEvents.splice(i, 1);
          }
          count += 1;
        }
        return { count };
      },
    },
    jobEvent: {
      async create({
        data,
      }: {
        data: {
          jobId: string;
          stage?: string | null;
          status?: string | null;
          level?: string;
          message?: string | null;
          meta?: unknown;
          at?: Date;
        };
      }) {
        const row: MockJobEvent = {
          id: randomUUID(),
          jobId: data.jobId,
          stage: data.stage ?? null,
          status: data.status ?? null,
          level: data.level ?? "info",
          message: data.message ?? null,
          meta: data.meta ?? null,
          at: data.at ?? new Date(),
        };
        jobEvents.push(row);
        return row;
      },
      async findMany({
        where,
        orderBy,
        take,
      }: {
        where?: { jobId?: string; at?: { gt?: Date } };
        orderBy?: { at?: "asc" | "desc" };
        take?: number;
      } = {}) {
        let items = jobEvents.filter((ev) => {
          if (where?.jobId && ev.jobId !== where.jobId) return false;
          if (where?.at?.gt && ev.at <= where.at.gt) return false;
          return true;
        });
        if (orderBy?.at) {
          const dir = orderBy.at === "asc" ? 1 : -1;
          items = [...items].sort((a, b) => (a.at.getTime() - b.at.getTime()) * dir);
        }
        return take !== undefined ? items.slice(0, take) : items;
      },
    },
    ledgerEntry: {
      async create({
        data,
      }: {
        data: Omit<MockLedgerEntry, "id" | "createdAt" | "orderId" | "note" | "adminTest"> & {
          orderId?: string | null;
          note?: string | null;
          adminTest?: boolean;
        };
      }) {
        if (ledgerEntries.has(data.idempotencyKey)) {
          throw new Error(`Unique constraint failed on idempotencyKey: ${data.idempotencyKey}`);
        }
        const row: MockLedgerEntry = {
          id: randomUUID(),
          userId: data.userId,
          type: data.type,
          amount: data.amount,
          balanceAfter: data.balanceAfter,
          jobId: data.jobId ?? null,
          orderId: data.orderId ?? null,
          idempotencyKey: data.idempotencyKey,
          note: data.note ?? null,
          adminTest: data.adminTest ?? false,
          createdAt: new Date(),
        };
        ledgerEntries.set(data.idempotencyKey, row);
        return row;
      },
      async findMany({
        where,
        orderBy,
        skip,
        take,
      }: {
        where?: { userId?: string; jobId?: string };
        orderBy?: { createdAt?: "asc" | "desc" };
        skip?: number;
        take?: number;
      } = {}) {
        let list = [...ledgerEntries.values()].filter((e) => {
          if (where?.userId && e.userId !== where.userId) return false;
          if (where?.jobId && e.jobId !== where.jobId) return false;
          return true;
        });
        if (orderBy?.createdAt) {
          const dir = orderBy.createdAt === "asc" ? 1 : -1;
          list.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir);
        }
        const s = skip ?? 0;
        return take !== undefined ? list.slice(s, s + take) : list.slice(s);
      },
      async count({ where }: { where?: { userId?: string } } = {}) {
        if (!where?.userId) return ledgerEntries.size;
        return [...ledgerEntries.values()].filter((e) => e.userId === where.userId).length;
      },
      async updateMany({
        where,
        data,
      }: {
        where: { jobId?: string | { in?: string[] } };
        data: { jobId?: string | null };
      }) {
        let count = 0;
        for (const [k, row] of ledgerEntries.entries()) {
          if (where.jobId !== undefined) {
            if (typeof where.jobId === "string" && row.jobId !== where.jobId) continue;
            if (
              typeof where.jobId === "object" &&
              where.jobId?.in &&
              (!row.jobId || !where.jobId.in.includes(row.jobId))
            ) {
              continue;
            }
          }
          ledgerEntries.set(k, { ...row, ...data });
          count += 1;
        }
        return { count };
      },
    },
    order: {
      async create({ data }: { data: Partial<MockOrder> & { userId: string; planId: string; amountMmk: number; amountThb: number; currency: string; amountMinor: number; method: MockOrder["method"] } }) {
        const row: MockOrder = {
          id: data.id ?? randomUUID(),
          userId: data.userId,
          planId: data.planId,
          amountMmk: data.amountMmk,
          amountThb: data.amountThb,
          currency: data.currency,
          amountMinor: data.amountMinor,
          method: data.method,
          reference: data.reference ?? null,
          senderName: data.senderName ?? null,
          senderPhone: data.senderPhone ?? null,
          proofPath: data.proofPath ?? null,
          stripeSessionId: data.stripeSessionId ?? null,
          status: data.status ?? "PENDING",
          resolvedBy: data.resolvedBy ?? null,
          resolvedAt: data.resolvedAt ?? null,
          note: data.note ?? null,
          createdAt: new Date(),
        };
        orders.set(row.id, row);
        return row;
      },
      async findUnique({ where }: { where: { id?: string; stripeSessionId?: string } }) {
        if (where.id) return orders.get(where.id) ?? null;
        if (where.stripeSessionId) {
          for (const o of orders.values()) {
            if (o.stripeSessionId === where.stripeSessionId) return o;
          }
        }
        return null;
      },
      async findMany({
        where,
        include,
        orderBy,
        skip,
        take,
      }: {
        where?: Parameters<typeof matchesOrderWhere>[1];
        include?: { user?: unknown };
        orderBy?: { createdAt?: "asc" | "desc" };
        skip?: number;
        take?: number;
      } = {}) {
        let list = [...orders.values()].filter((o) => matchesOrderWhere(o, where));
        if (orderBy?.createdAt) {
          const dir = orderBy.createdAt === "asc" ? 1 : -1;
          list.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir);
        }
        const s = skip ?? 0;
        const sliced = take !== undefined ? list.slice(s, s + take) : list.slice(s);
        if (include?.user) {
          return sliced.map((o) => {
            const u = users.get(o.userId);
            return {
              ...o,
              user: u ? { id: u.id, email: u.email, name: u.name } : undefined,
            };
          });
        }
        return sliced;
      },
      async update({ where, data }: { where: { id: string }; data: Partial<MockOrder> }) {
        const cur = orders.get(where.id);
        if (!cur) throw new Error("Order not found");
        const upd = { ...cur, ...data };
        orders.set(where.id, upd);
        return upd;
      },
      async updateMany({
        where,
        data,
      }: {
        where: Parameters<typeof matchesOrderWhere>[1];
        data: Partial<MockOrder>;
      }) {
        let count = 0;
        for (const [id, o] of orders) {
          if (!matchesOrderWhere(o, where)) continue;
          orders.set(id, { ...o, ...data });
          count += 1;
        }
        return { count };
      },
      async count({ where }: { where?: Parameters<typeof matchesOrderWhere>[1] } = {}) {
        if (!where) return orders.size;
        return [...orders.values()].filter((o) => matchesOrderWhere(o, where)).length;
      },
    },
    funnelEvent: {
      async create({
        data,
      }: {
        data: { userId?: string | null; anonId?: string | null; step: string; meta?: unknown };
      }) {
        const row: MockFunnelEvent = {
          id: randomUUID(),
          userId: data.userId ?? null,
          anonId: data.anonId ?? null,
          step: data.step,
          meta: data.meta ?? null,
          at: new Date(),
        };
        funnelEvents.push(row);
        return row;
      },
      async findMany({
        where,
        orderBy,
        skip,
        take,
      }: {
        where?: { step?: { startsWith?: string }; at?: { gte?: Date } };
        orderBy?: { at?: "asc" | "desc" };
        skip?: number;
        take?: number;
      } = {}) {
        let list = funnelEvents.filter((f) => {
          if (where?.step?.startsWith && !f.step.startsWith(where.step.startsWith)) return false;
          if (where?.at?.gte && f.at < where.at.gte) return false;
          return true;
        });
        if (orderBy?.at) {
          const dir = orderBy.at === "asc" ? 1 : -1;
          list = [...list].sort((a, b) => (a.at.getTime() - b.at.getTime()) * dir);
        }
        const s = skip ?? 0;
        return take !== undefined ? list.slice(s, s + take) : list.slice(s);
      },
      async count({ where }: { where?: { step?: { startsWith?: string } } } = {}) {
        if (!where?.step?.startsWith) return funnelEvents.length;
        return funnelEvents.filter((f) => f.step.startsWith(where.step!.startsWith!)).length;
      },
    },
    userKey: {
      async findUnique({
        where,
      }: {
        where: { userId_provider?: { userId: string; provider: string } };
      }) {
        if (where.userId_provider) {
          return (
            userKeys.get(`${where.userId_provider.userId}:${where.userId_provider.provider}`) ??
            null
          );
        }
        return null;
      },
      async findMany({ where }: { where?: { userId?: string } } = {}) {
        return [...userKeys.values()].filter((k) => {
          if (where?.userId && k.userId !== where.userId) return false;
          return true;
        });
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { userId_provider: { userId: string; provider: string } };
        create: Omit<MockUserKey, "id" | "createdAt"> & { id?: string };
        update: Partial<MockUserKey>;
      }) {
        const key = `${where.userId_provider.userId}:${where.userId_provider.provider}`;
        const existing = userKeys.get(key);
        const row: MockUserKey = existing
          ? { ...existing, ...update }
          : {
              id: create.id ?? randomUUID(),
              userId: create.userId,
              provider: create.provider,
              cipherText: create.cipherText,
              last4: create.last4,
              lastTestedAt: create.lastTestedAt ?? null,
              createdAt: new Date(),
            };
        userKeys.set(key, row);
        return row;
      },
      async update({ where, data }: { where: { id: string }; data: Partial<MockUserKey> }) {
        for (const [k, row] of userKeys) {
          if (row.id === where.id) {
            const updated = { ...row, ...data };
            userKeys.set(k, updated);
            return updated;
          }
        }
        throw new Error("UserKey not found");
      },
      async deleteMany({
        where,
      }: {
        where?: { userId?: string; provider?: string };
      } = {}) {
        let count = 0;
        for (const [k, row] of userKeys) {
          if (where?.userId && row.userId !== where.userId) continue;
          if (where?.provider && row.provider !== where.provider) continue;
          userKeys.delete(k);
          count += 1;
        }
        return { count };
      },
    },
    userMediaCookie: {
      async findUnique({
        where,
      }: {
        where: { userId_platform?: { userId: string; platform: string } };
      }) {
        if (where.userId_platform) {
          return (
            userMediaCookies.get(
              `${where.userId_platform.userId}:${where.userId_platform.platform}`,
            ) ?? null
          );
        }
        return null;
      },
      async findMany({
        where,
      }: {
        where?: { userId?: string; platform?: string };
      } = {}) {
        return [...userMediaCookies.values()].filter((c) => {
          if (where?.userId && c.userId !== where.userId) return false;
          if (where?.platform && c.platform !== where.platform) return false;
          return true;
        });
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { userId_platform: { userId: string; platform: string } };
        create: {
          id?: string;
          userId: string;
          platform: string;
          encryptedValue: string;
        };
        update: Partial<MockUserMediaCookie>;
      }) {
        const key = `${where.userId_platform.userId}:${where.userId_platform.platform}`;
        const existing = userMediaCookies.get(key);
        const now = new Date();
        const row: MockUserMediaCookie = existing
          ? {
              ...existing,
              ...update,
              updatedAt: now,
            }
          : {
              id: create.id ?? randomUUID(),
              userId: create.userId,
              platform: create.platform,
              encryptedValue: create.encryptedValue,
              createdAt: now,
              updatedAt: now,
            };
        userMediaCookies.set(key, row);
        return row;
      },
      async deleteMany({
        where,
      }: {
        where?: { userId?: string; platform?: string };
      } = {}) {
        let count = 0;
        for (const [k, row] of userMediaCookies) {
          if (where?.userId && row.userId !== where.userId) continue;
          if (where?.platform && row.platform !== where.platform) continue;
          userMediaCookies.delete(k);
          count += 1;
        }
        return { count };
      },
    },
    userVoiceProfile: {
      async findUnique({ where }: { where: { id: string } }) {
        return userVoiceProfiles.get(where.id) ?? null;
      },
      async findFirst({ where }: { where: { id?: string; userId?: string } }) {
        for (const row of userVoiceProfiles.values()) {
          if (where.id && row.id !== where.id) continue;
          if (where.userId && row.userId !== where.userId) continue;
          return row;
        }
        return null;
      },
      async findMany({
        where,
        orderBy,
      }: {
        where?: { userId?: string; gender?: string; provider?: string };
        orderBy?: { createdAt?: "asc" | "desc" };
      } = {}) {
        const list = [...userVoiceProfiles.values()].filter((p) => {
          if (where?.userId && p.userId !== where.userId) return false;
          if (where?.gender && p.gender !== where.gender) return false;
          if (where?.provider && p.provider !== where.provider) return false;
          return true;
        });
        if (orderBy?.createdAt) {
          list.sort((a, b) =>
            orderBy.createdAt === "asc"
              ? a.createdAt.getTime() - b.createdAt.getTime()
              : b.createdAt.getTime() - a.createdAt.getTime(),
          );
        }
        return list;
      },
      async create({
        data,
      }: {
        data: {
          id?: string;
          userId: string;
          name: string;
          gender: string;
          provider: string;
          externalVoiceId: string;
          sampleAudioUrl?: string | null;
        };
      }) {
        const row: MockUserVoiceProfile = {
          id: data.id ?? randomUUID(),
          userId: data.userId,
          name: data.name,
          gender: data.gender,
          provider: data.provider,
          externalVoiceId: data.externalVoiceId,
          sampleAudioUrl: data.sampleAudioUrl ?? null,
          createdAt: new Date(),
        };
        userVoiceProfiles.set(row.id, row);
        return row;
      },
      async delete({ where }: { where: { id: string } }) {
        const existing = userVoiceProfiles.get(where.id);
        if (!existing) throw new Error("UserVoiceProfile not found");
        userVoiceProfiles.delete(where.id);
        return existing;
      },
      async deleteMany({
        where,
      }: {
        where?: { id?: string; userId?: string };
      } = {}) {
        let count = 0;
        for (const [k, row] of userVoiceProfiles) {
          if (where?.id && row.id !== where.id) continue;
          if (where?.userId && row.userId !== where.userId) continue;
          userVoiceProfiles.delete(k);
          count += 1;
        }
        return { count };
      },
    },
  };

  return prisma;
}

export type MockPrisma = ReturnType<typeof createMockPrisma>;
