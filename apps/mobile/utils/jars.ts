import { z } from "zod";

const integer = z.string().regex(/^\d+$/);

export const JAR_ARTS = [
  "rent",
  "travel",
  "rainy-day",
  "home",
  "car",
  "education",
  "wedding",
  "gift",
  "health",
  "business",
] as const;
export type JarArt = (typeof JAR_ARTS)[number];

export const JAR_ART_LABELS: Record<JarArt, string> = {
  rent: "Rent",
  travel: "Travel",
  "rainy-day": "Rainy day",
  home: "Home",
  car: "Car",
  education: "School",
  wedding: "Wedding",
  gift: "Gifts",
  health: "Health",
  business: "Business",
};

const market = {
  apy: z.number().finite().nonnegative().max(10).nullable(),
  depositableMinor: integer,
  depositsOpen: z.boolean(),
  withdrawalsOpen: z.boolean(),
};

export const JarSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  art: z.enum(JAR_ARTS),
  targetMinor: integer.nullable(),
  keepUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  kept: z.boolean(),
  valueMinor: integer.nullable(),
  availableMinor: integer.nullable(),
  earnedMinor: integer.nullable(),
  pending: z.boolean(),
  createdAt: z.string(),
});
export type Jar = z.infer<typeof JarSchema>;

export const JarListSchema = z.object({
  jars: z.array(JarSchema),
  totalMinor: integer.nullable(),
  ...market,
});
export type JarList = z.infer<typeof JarListSchema>;

export const JarDetailSchema = JarSchema.extend({
  ...market,
  activity: z.array(
    z.object({
      signature: z.string(),
      direction: z.enum(["in", "out"]),
      status: z.enum(["pending", "confirmed"]),
      amountMinor: integer.nullable(),
      penaltyMinor: integer.nullable(),
      at: z.string(),
    })
  ),
});
export type JarDetail = z.infer<typeof JarDetailSchema>;

export interface JarInput {
  name: string;
  art: JarArt;
  targetMinor?: string | null;
  keepUntil?: string | null;
}

export const minorToDollars = (minor: string | null | undefined) =>
  minor == null ? null : Number(minor) / 1e6;

/**
 * What a typed amount takes out of a Jar. The keypad stops at cents and a
 * balance does not, so an amount within a cent of it means all of it.
 */
export function jarWithdrawal(amount: number, availableMinor: string) {
  const available = BigInt(availableMinor);
  const cents = BigInt(Math.round(amount * 100));
  const all = cents > 0n && cents >= available / 10_000n;
  return {
    all,
    over: cents > (available + 9_999n) / 10_000n,
    minor: all ? available : cents * 10_000n,
  };
}

/**
 * What breaking a kept Jar early costs on `amountMinor`: the interest that
 * share of the Jar earned, plus 1% of it. The server computes the charge at
 * the live price, so the phone pads its estimate before agreeing to it.
 */
export function earlyBreakEstimate(
  amountMinor: bigint,
  jar: Pick<Jar, "valueMinor" | "earnedMinor">
) {
  const value = BigInt(jar.valueMinor ?? "0");
  const earned = BigInt(jar.earnedMinor ?? "0");
  const ceil = (n: bigint, d: bigint) => (n + d - 1n) / d;
  const interest = value > 0n ? ceil(earned * amountMinor, value) : 0n;
  const estimate = interest + ceil(amountMinor * 100n, 10_000n);
  const margin = estimate / 50n > 10_000n ? estimate / 50n : 10_000n;
  return { estimate, ceiling: estimate + margin };
}

/** A UTC calendar day `months` from today, as the server stores it. */
export function monthsFromToday(months: number, now = new Date()) {
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, now.getUTCDate())
  );
  return d.toISOString().slice(0, 10);
}

export function formatKeepUntil(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
