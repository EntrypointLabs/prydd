import { z } from "zod";

const NoticeSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["security", "info"]),
  title: z.string().min(1),
  subtitle: z.string().min(1),
  body: z.array(z.string()),
  // A link the app cannot trust is dropped; the notice itself still shows.
  link: z
    .object({
      label: z.string().min(1),
      url: z.string().startsWith("https://"),
    })
    .nullable()
    .catch(null),
  // When it stops running. A server that does not say leaves it to its own
  // next answer to withdraw the notice.
  until: z.string().datetime().nullable().catch(null),
});
export type HomeNotice = z.infer<typeof NoticeSchema>;

export const NOTICES_STORE = "notices:server";

export interface NoticeStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/**
 * The notices in a server answer. One this build cannot read, such as a kind
 * added after it shipped, is left out and the others still show.
 */
export function parseNotices(payload: unknown): HomeNotice[] {
  if (!Array.isArray(payload)) return [];
  return payload.flatMap((item) => {
    const parsed = NoticeSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Those still running at `now`: a phone offline past a notice's end drops it. */
export function runningNotices(
  notices: HomeNotice[],
  now: number
): HomeNotice[] {
  return notices.filter(
    (notice) => notice.until === null || now < Date.parse(notice.until)
  );
}

/**
 * The latest end among `notices` that has passed by `now`, or 0 while none
 * has. `runningNotices` gives the same answer for it as for `now`, and it
 * changes only when a notice ends, so a screen can read it on every render.
 */
export function lastEndBy(notices: HomeNotice[], now: number): number {
  let last = 0;
  for (const notice of notices) {
    if (notice.until === null) continue;
    const end = Date.parse(notice.until);
    if (end <= now && end > last) last = end;
  }
  return last;
}

/**
 * What the server wants on Home right now, or what this device last heard
 * when the server cannot be reached: a warning should outlast a launch with
 * no network. Never throws.
 */
export async function loadNotices(
  fetchLive: () => Promise<unknown>,
  store: NoticeStore
): Promise<HomeNotice[]> {
  let live: HomeNotice[];
  try {
    live = parseNotices(await fetchLive());
  } catch {
    return readStored(store);
  }
  await store.setItem(NOTICES_STORE, JSON.stringify(live)).catch(() => {});
  return live;
}

async function readStored(store: NoticeStore): Promise<HomeNotice[]> {
  try {
    const raw = await store.getItem(NOTICES_STORE);
    return raw ? parseNotices(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}
