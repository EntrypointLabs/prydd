import type { AttestationService } from '../attestation/attestation.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { TurnkeyService } from '../turnkey/turnkey.service';
import type {
  AccountSigner,
  DeviceKeyRow,
  DeviceStore,
  LinkRequestRow,
  NewDeviceKey,
  NewLinkRequest,
} from './device.store';
import { DevicesService, LINK_REQUEST_TTL_MS } from './devices.service';

const USER = 'user-1';
const SUB_ORG = 'sub-org-1';
const FIRST_KEY = '02aa';
const NEW_KEY = '03bb';
const NOW = new Date('2026-12-09T12:00:00Z');

class FakeStore implements DeviceStore {
  signer: AccountSigner | null = {
    subOrganizationId: SUB_ORG,
    firstKey: { hardwarePublicKey: FIRST_KEY, security: 'strongbox' },
  };
  keys: DeviceKeyRow[] = [];
  requests: LinkRequestRow[] = [];
  private seq = 0;

  accountSigner() {
    return Promise.resolve(this.signer);
  }
  activeKeys(subOrganizationId: string) {
    return Promise.resolve(
      this.keys.filter(
        (k) => k.subOrganizationId === subOrganizationId && !k.removedAt,
      ),
    );
  }
  addKeys(rows: NewDeviceKey[]) {
    for (const row of rows) {
      if (
        this.keys.some(
          (k) =>
            k.subOrganizationId === row.subOrganizationId &&
            k.hardwarePublicKey === row.hardwarePublicKey,
        )
      ) {
        continue;
      }
      this.keys.push({
        id: `key-${++this.seq}`,
        platform: null,
        security: null,
        addedAt: NOW,
        removedAt: null,
        ...row,
      } as DeviceKeyRow);
    }
    return Promise.resolve();
  }
  markRemoved(id: string, at: Date) {
    const key = this.keys.find((k) => k.id === id);
    if (key) key.removedAt = at;
    return Promise.resolve();
  }
  insertRequest(row: NewLinkRequest) {
    const created = {
      id: `req-${++this.seq}`,
      status: 'pending',
      createdAt: NOW,
      decidedAt: null,
      security: null,
      ...row,
    } as LinkRequestRow;
    this.requests.push(created);
    return Promise.resolve(created);
  }
  findRequest(id: string) {
    return Promise.resolve(this.requests.find((r) => r.id === id) ?? null);
  }
  pendingRequests(userId: string) {
    return Promise.resolve(
      this.requests.filter(
        (r) => r.userId === userId && r.status === 'pending',
      ),
    );
  }
  decideRequest(id: string, status: 'approved' | 'declined', at: Date) {
    const request = this.requests.find((r) => r.id === id);
    if (!request || request.status !== 'pending') return Promise.resolve(false);
    request.status = status;
    request.decidedAt = at;
    return Promise.resolve(true);
  }
}

function setup() {
  const store = new FakeStore();
  let turnkeyKeys = [{ apiKeyId: 'api-1', publicKey: FIRST_KEY }];
  const attestedKey = { value: NEW_KEY };
  const notifications = {
    notifyDeviceLinkRequest: jest.fn().mockResolvedValue(undefined),
    notifySecurityAlert: jest.fn().mockResolvedValue(undefined),
  };
  const service = new DevicesService(
    store,
    {
      verify: jest.fn(() =>
        Promise.resolve({
          hardwarePublicKey: attestedKey.value,
          security: 'TrustedEnvironment',
        }),
      ),
    } as unknown as AttestationService,
    {
      consumerKeys: () =>
        Promise.resolve({ userId: 'tk-user', keys: turnkeyKeys }),
    } as unknown as TurnkeyService,
    notifications as unknown as NotificationsService,
  );
  return {
    store,
    service,
    notifications,
    attestedKey,
    setTurnkeyKeys: (keys: string[]) => {
      turnkeyKeys = keys.map((publicKey, i) => ({
        apiKeyId: `api-${i + 1}`,
        publicKey,
      }));
    },
  };
}

const linkBody = {
  platform: 'android' as const,
  attestation: 'chain',
  nonce: 'nonce',
  deviceName: 'Solana Seeker',
};

describe('DevicesService', () => {
  it('lists the Account’s first phone, unnamed, before any second phone joins', async () => {
    const { service } = setup();
    await expect(service.list(USER)).resolves.toEqual([
      expect.objectContaining({
        id: 'first',
        hardwarePublicKey: FIRST_KEY,
        platform: 'android',
      }),
    ]);
  });

  it('records a request with the attested key and tells the other phones', async () => {
    const { service, store, notifications } = setup();
    const { id, expiresAt } = await service.requestLink(USER, linkBody, NOW);

    expect(store.requests[0]).toMatchObject({
      hardwarePublicKey: NEW_KEY,
      subOrganizationId: SUB_ORG,
      deviceName: 'Solana Seeker',
    });
    expect(new Date(expiresAt).getTime()).toBe(
      NOW.getTime() + LINK_REQUEST_TTL_MS,
    );
    expect(notifications.notifyDeviceLinkRequest).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ requestId: id, deviceName: 'Solana Seeker' }),
    );
  });

  it('refuses a request from a phone that can already approve', async () => {
    const { service, attestedKey } = setup();
    attestedKey.value = FIRST_KEY;
    await expect(
      service.requestLink(USER, linkBody, NOW),
    ).rejects.toMatchObject({ code: 'ALREADY_LINKED' });
  });

  it('will not approve until Turnkey holds the new key', async () => {
    const { service, store } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);

    await expect(
      service.approve(USER, id, { deviceName: 'iPhone', platform: 'ios' }, NOW),
    ).rejects.toMatchObject({ code: 'KEY_NOT_ADDED' });
    expect(store.requests[0].status).toBe('pending');
    expect(store.keys).toHaveLength(0);
  });

  it('records both phones on the first approval', async () => {
    const { service, store, setTurnkeyKeys, notifications } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);

    await service.approve(
      USER,
      id,
      { deviceName: 'iPhone', platform: 'ios' },
      NOW,
    );

    expect(store.requests[0].status).toBe('approved');
    const names = (await service.list(USER)).map((d) => d.name);
    expect(names).toEqual(['iPhone', 'Solana Seeker']);
    expect(notifications.notifySecurityAlert).toHaveBeenCalled();
    await expect(service.requestStatus(USER, id, NOW)).resolves.toEqual({
      status: 'approved',
    });
  });

  it('treats a request past its time as expired and closed', async () => {
    const { service, setTurnkeyKeys } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);
    const later = new Date(NOW.getTime() + LINK_REQUEST_TTL_MS + 1);

    await expect(service.requestStatus(USER, id, later)).resolves.toEqual({
      status: 'expired',
    });
    await expect(service.pendingRequests(USER, later)).resolves.toEqual([]);
    await expect(
      service.approve(
        USER,
        id,
        { deviceName: 'iPhone', platform: 'ios' },
        later,
      ),
    ).rejects.toMatchObject({ code: 'REQUEST_CLOSED' });
  });

  it('cannot approve a declined request', async () => {
    const { service, setTurnkeyKeys } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    await service.decline(USER, id, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);

    await expect(
      service.approve(USER, id, { deviceName: 'iPhone', platform: 'ios' }, NOW),
    ).rejects.toMatchObject({ code: 'REQUEST_CLOSED' });
  });

  it('hides another Consumer’s request', async () => {
    const { service } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    await expect(
      service.requestStatus('someone-else', id, NOW),
    ).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
  });

  describe('remove', () => {
    const linked = async () => {
      const ctx = setup();
      const { id } = await ctx.service.requestLink(USER, linkBody, NOW);
      ctx.setTurnkeyKeys([FIRST_KEY, NEW_KEY]);
      await ctx.service.approve(
        USER,
        id,
        { deviceName: 'iPhone', platform: 'ios' },
        NOW,
      );
      const seeker = (await ctx.service.list(USER)).find(
        (d) => d.hardwarePublicKey === NEW_KEY,
      )!;
      return { ...ctx, seeker };
    };

    it('refuses while Turnkey still holds the key', async () => {
      const { service, seeker } = await linked();
      await expect(service.remove(USER, seeker.id, NOW)).rejects.toMatchObject({
        code: 'KEY_STILL_PRESENT',
      });
    });

    it('marks the phone removed once its key is gone from Turnkey', async () => {
      const { service, seeker, setTurnkeyKeys } = await linked();
      setTurnkeyKeys([FIRST_KEY]);

      await service.remove(USER, seeker.id, NOW);

      const left = await service.list(USER);
      expect(left.map((d) => d.hardwarePublicKey)).toEqual([FIRST_KEY]);
    });

    it('keeps the last phone', async () => {
      const { service, seeker, setTurnkeyKeys } = await linked();
      setTurnkeyKeys([FIRST_KEY]);
      await service.remove(USER, seeker.id, NOW);
      const [iphone] = await service.list(USER);
      setTurnkeyKeys([]);

      await expect(service.remove(USER, iphone.id, NOW)).rejects.toMatchObject({
        code: 'LAST_DEVICE',
      });
    });
  });
});
