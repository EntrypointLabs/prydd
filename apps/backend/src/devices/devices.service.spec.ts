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
import {
  DevicesService,
  LINK_REQUEST_TTL_MS,
  REMOVAL_GRACE_MS,
} from './devices.service';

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
  failApprove = false;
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
  private addKeys(rows: NewDeviceKey[]) {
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
        removalStartedAt: null,
        ...row,
      } as DeviceKeyRow);
    }
  }
  reserveRemoval(
    id: string,
    subOrganizationId: string,
    at: Date,
    freshSince: Date,
    onSigner: ReadonlySet<string>,
  ) {
    const active = this.keys.filter(
      (k) => k.subOrganizationId === subOrganizationId && !k.removedAt,
    );
    const key = active.find((k) => k.id === id);
    const remaining = active.filter(
      (k) =>
        k.id !== id &&
        onSigner.has(k.hardwarePublicKey) &&
        !(k.removalStartedAt && k.removalStartedAt > freshSince),
    );
    if (!key || remaining.length === 0) return Promise.resolve(false);
    key.removalStartedAt = at;
    return Promise.resolve(true);
  }
  markRemoved(id: string, at: Date) {
    const key = this.keys.find((k) => k.id === id && !k.removedAt);
    if (!key) return Promise.resolve(false);
    key.removedAt = at;
    return Promise.resolve(true);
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
  declinePending(userId: string, at: Date) {
    for (const r of this.requests) {
      if (r.userId === userId && r.status === 'pending') {
        r.status = 'declined';
        r.decidedAt = at;
      }
    }
    return Promise.resolve();
  }
  declineRequest(id: string, at: Date) {
    const request = this.requests.find((r) => r.id === id);
    if (!request || request.status !== 'pending') return Promise.resolve(false);
    request.status = 'declined';
    request.decidedAt = at;
    return Promise.resolve(true);
  }
  unapprovedRequests(userId: string) {
    return Promise.resolve(
      this.requests.filter(
        (r) =>
          r.userId === userId &&
          (r.status === 'pending' || r.status === 'declined'),
      ),
    );
  }
  approveRequest(
    id: string,
    at: Date,
    rows: NewDeviceKey[],
    options: { settle?: boolean } = {},
  ) {
    const request = this.requests.find((r) => r.id === id);
    const open = options.settle
      ? request?.status === 'pending' || request?.status === 'declined'
      : request?.status === 'pending' && request.expiresAt > at;
    if (!request || !open || this.failApprove) {
      return Promise.resolve(false);
    }
    request.status = 'approved';
    request.decidedAt = at;
    this.addKeys(rows);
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
    const { service } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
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

  it('closes an earlier request when the phone asks again', async () => {
    const { service, store, setTurnkeyKeys } = setup();
    const first = await service.requestLink(USER, linkBody, NOW);
    await service.requestLink(USER, linkBody, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);

    expect(store.requests.map((r) => r.status)).toEqual([
      'declined',
      'pending',
    ]);
    await expect(
      service.approve(
        USER,
        first.id,
        { deviceName: 'iPhone', platform: 'ios' },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'REQUEST_CLOSED' });
  });

  it('records no phone when the approval does not land', async () => {
    const { service, store, setTurnkeyKeys } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);
    store.failApprove = true;

    await expect(
      service.approve(USER, id, { deviceName: 'iPhone', platform: 'ios' }, NOW),
    ).rejects.toMatchObject({ code: 'REQUEST_CLOSED' });
    expect(store.keys).toHaveLength(0);
    expect(store.requests[0].status).toBe('pending');
  });

  it('closes a request that runs out while Turnkey is read', async () => {
    const { service, setTurnkeyKeys } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);
    const justBefore = new Date(NOW.getTime() + LINK_REQUEST_TTL_MS - 1);
    const realNow = Date.now();
    jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(realNow)
      .mockReturnValueOnce(realNow + 5);

    await expect(
      service.approve(
        USER,
        id,
        { deviceName: 'iPhone', platform: 'ios' },
        justBefore,
      ),
    ).rejects.toMatchObject({ code: 'REQUEST_CLOSED' });
    jest.restoreAllMocks();
  });

  it('records a phone whose key landed though the confirm never did', async () => {
    const { service, setTurnkeyKeys, notifications } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);
    const later = new Date(NOW.getTime() + LINK_REQUEST_TTL_MS + 1);

    await expect(service.requestStatus(USER, id, later)).resolves.toEqual({
      status: 'approved',
    });
    const phones = await service.list(USER, later);
    expect(phones.map((d) => [d.name, d.hardwarePublicKey])).toEqual([
      ['Android phone', FIRST_KEY],
      ['Solana Seeker', NEW_KEY],
    ]);
    expect(notifications.notifySecurityAlert).toHaveBeenCalled();
  });

  it('will not decline while the request’s key is on the signer', async () => {
    const { service, store, setTurnkeyKeys } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);

    await expect(service.decline(USER, id, NOW)).rejects.toMatchObject({
      code: 'KEY_STILL_PRESENT',
    });
    expect(store.requests[0].status).toBe('pending');
  });

  it('records a declined request whose key reached the signer after all', async () => {
    const { service, setTurnkeyKeys } = setup();
    const { id } = await service.requestLink(USER, linkBody, NOW);
    await service.decline(USER, id, NOW);
    setTurnkeyKeys([FIRST_KEY, NEW_KEY]);

    const phones = await service.list(USER, NOW);
    expect(phones.map((d) => d.hardwarePublicKey)).toContain(NEW_KEY);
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

    it('keeps a reserved phone approving until its key is gone', async () => {
      const { service, seeker, setTurnkeyKeys } = await linked();
      await service.startRemoval(USER, seeker.id, NOW);

      expect((await service.list(USER, NOW)).length).toBe(2);
      await expect(
        service.confirmRemoval(USER, seeker.id, NOW),
      ).rejects.toMatchObject({ code: 'KEY_STILL_PRESENT' });

      setTurnkeyKeys([FIRST_KEY]);
      await service.confirmRemoval(USER, seeker.id, NOW);
      const left = await service.list(USER, NOW);
      expect(left.map((d) => d.hardwarePublicKey)).toEqual([FIRST_KEY]);
    });

    it('records a removal whose confirm never arrived', async () => {
      const { service, seeker, setTurnkeyKeys } = await linked();
      await service.startRemoval(USER, seeker.id, NOW);
      setTurnkeyKeys([FIRST_KEY]);

      const left = await service.list(USER, NOW);
      expect(left.map((d) => d.hardwarePublicKey)).toEqual([FIRST_KEY]);
    });

    it('lets only one of two phones removing each other go ahead', async () => {
      const { service, seeker } = await linked();
      const [iphone] = await service.list(USER);

      const results = await Promise.allSettled([
        service.startRemoval(USER, seeker.id, NOW),
        service.startRemoval(USER, iphone.id, NOW),
      ]);

      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    });

    it('does not count a phone whose key is already gone as the one left', async () => {
      const { service, seeker, setTurnkeyKeys } = await linked();
      const [iphone] = await service.list(USER);
      await service.startRemoval(USER, seeker.id, NOW);
      setTurnkeyKeys([FIRST_KEY]);
      const later = new Date(NOW.getTime() + REMOVAL_GRACE_MS + 1);

      await expect(
        service.startRemoval(USER, iphone.id, later),
      ).rejects.toMatchObject({ code: 'LAST_DEVICE' });
    });
  });
});
