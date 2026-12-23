import { InMemoryPreparedTxStore } from './prepared-tx.memory';

describe('InMemoryPreparedTxStore', () => {
  it('returns what was set until the ttl passes', async () => {
    let now = 1_000_000;
    const store = new InMemoryPreparedTxStore(() => now);

    await store.set('k', { messageBase64: 'm' }, 60);
    await expect(store.get('k')).resolves.toEqual({ messageBase64: 'm' });

    now += 61_000;
    await expect(store.get('k')).resolves.toBeNull();
  });

  it('lets only the first claim a key until it expires', async () => {
    let now = 1_000_000;
    const store = new InMemoryPreparedTxStore(() => now);
    await expect(store.claim('k', 'first', 60)).resolves.toBe(true);
    await expect(store.claim('k', 'second', 60)).resolves.toBe(false);
    await expect(store.get('k')).resolves.toBe('first');
    now += 61_000;
    await expect(store.claim('k', 'second', 60)).resolves.toBe(true);
  });

  it('forgets a deleted key', async () => {
    const store = new InMemoryPreparedTxStore();
    await store.set('k', 'v', 60);
    await store.delete('k');
    await expect(store.get('k')).resolves.toBeNull();
  });
});
