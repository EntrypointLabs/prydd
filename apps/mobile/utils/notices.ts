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
