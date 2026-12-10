import { Inject, Injectable, Logger } from '@nestjs/common';

import { AttestationService } from '../attestation/attestation.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TurnkeyService } from '../turnkey/turnkey.service';
import { DEVICE_STORE, type DeviceStore } from './device.store';
import { DeviceLinkError } from './devices.errors';
import type { ApproveLinkRequestDto, CreateLinkRequestDto } from './dtos';

export const LINK_REQUEST_TTL_MS = 10 * 60 * 1000;

export type LinkRequestStatus = 'pending' | 'approved' | 'declined' | 'expired';

export interface DeviceView {
  id: string;
  name: string | null;
  platform: 'ios' | 'android' | null;
  hardwarePublicKey: string;
  addedAt: string | null;
}

/**
 * Lets a second phone approve for an Account (ADR 0045).
 *
 * The backend never adds or removes a key. A phone that already approves
 * stamps the Turnkey activity itself; this only records requests, tells the
 * other phones, and reads Turnkey back to confirm what a phone did.
 */
@Injectable()
export class DevicesService {
  private readonly logger = new Logger(DevicesService.name);

  constructor(
    @Inject(DEVICE_STORE) private readonly store: DeviceStore,
    private readonly attestation: AttestationService,
    private readonly turnkey: TurnkeyService,
    private readonly notifications: NotificationsService,
  ) {}

  async requestLink(
    userId: string,
    dto: CreateLinkRequestDto,
    now = new Date(),
  ): Promise<{ id: string; expiresAt: string }> {
    const signer = await this.requireSigner(userId);
    const verified = await this.attestation.verify(userId, {
      platform: dto.platform,
      attestation: dto.attestation,
      nonce: dto.nonce,
      hardwarePublicKey: dto.hardwarePublicKey,
    });

    const devices = await this.list(userId);
    if (
      devices.some((d) => d.hardwarePublicKey === verified.hardwarePublicKey)
    ) {
      throw new DeviceLinkError(
        'ALREADY_LINKED',
        'this phone can already approve for the Account',
      );
    }

    // Asking again makes a new key on the phone and discards the old one, so
    // an earlier request would add a key nobody holds.
    await this.store.declinePending(userId, now);
    const request = await this.store.insertRequest({
      userId,
      subOrganizationId: signer.subOrganizationId,
      hardwarePublicKey: verified.hardwarePublicKey,
      deviceName: dto.deviceName,
      platform: dto.platform,
      security: verified.security ?? null,
      expiresAt: new Date(now.getTime() + LINK_REQUEST_TTL_MS),
    });
    this.logger.log(
      `devices.link_requested userId=${userId} requestId=${request.id}`,
    );

    await this.notifications.notifyDeviceLinkRequest(userId, {
      requestId: request.id,
      deviceName: dto.deviceName,
      expiresAt: request.expiresAt,
    });

    return { id: request.id, expiresAt: request.expiresAt.toISOString() };
  }

  async requestStatus(
    userId: string,
    id: string,
    now = new Date(),
  ): Promise<{ status: LinkRequestStatus }> {
    const request = await this.store.findRequest(id);
    if (!request || request.userId !== userId) {
      throw new DeviceLinkError('REQUEST_NOT_FOUND', 'no such request');
    }
    if (request.status === 'pending' && request.expiresAt <= now) {
      return { status: 'expired' };
    }
    return { status: request.status };
  }

  async pendingRequests(userId: string, now = new Date()) {
    const signer = await this.store.accountSigner(userId);
    if (!signer) return [];
    const rows = await this.store.pendingRequests(userId);
    return rows
      .filter(
        (r) =>
          r.expiresAt > now && r.subOrganizationId === signer.subOrganizationId,
      )
      .map((r) => ({
        id: r.id,
        deviceName: r.deviceName,
        platform: r.platform,
        hardwarePublicKey: r.hardwarePublicKey,
        createdAt: r.createdAt.toISOString(),
        expiresAt: r.expiresAt.toISOString(),
      }));
  }

  /** What a phone needs to stamp an add or a removal on Turnkey. */
  async signerKeys(userId: string) {
    const signer = await this.requireSigner(userId);
    const { userId: turnkeyUserId, keys } = await this.turnkey.consumerKeys(
      signer.subOrganizationId,
    );
    return { organizationId: signer.subOrganizationId, turnkeyUserId, keys };
  }

  async approve(
    userId: string,
    id: string,
    approver: ApproveLinkRequestDto,
    now = new Date(),
  ): Promise<void> {
    const startedAt = Date.now();
    const signer = await this.requireSigner(userId);
    const request = await this.store.findRequest(id);
    if (!request || request.userId !== userId) {
      throw new DeviceLinkError('REQUEST_NOT_FOUND', 'no such request');
    }
    if (
      request.status !== 'pending' ||
      request.expiresAt <= now ||
      request.subOrganizationId !== signer.subOrganizationId
    ) {
      throw new DeviceLinkError('REQUEST_CLOSED', 'this request is closed');
    }

    const { keys } = await this.turnkey.consumerKeys(signer.subOrganizationId);
    if (!keys.some((k) => k.publicKey === request.hardwarePublicKey)) {
      throw new DeviceLinkError(
        'KEY_NOT_ADDED',
        'the new phone key is not on the signer yet',
      );
    }

    // Until the first link the Account's only phone has no row here, and the
    // phone approving the first link can only be that one.
    const active = await this.store.activeKeys(signer.subOrganizationId);
    const seed =
      active.length === 0 && signer.firstKey
        ? [
            {
              userId,
              subOrganizationId: signer.subOrganizationId,
              hardwarePublicKey: signer.firstKey.hardwarePublicKey,
              security: signer.firstKey.security,
              deviceName: approver.deviceName,
              platform: approver.platform,
            },
          ]
        : [];

    // The Turnkey read takes real time; a request that ran out during it is
    // closed, so expiry is judged at the moment of the write.
    const decidedAt = new Date(now.getTime() + (Date.now() - startedAt));
    const approved = await this.store.approveRequest(id, decidedAt, [
      ...seed,
      {
        userId,
        subOrganizationId: signer.subOrganizationId,
        hardwarePublicKey: request.hardwarePublicKey,
        security: request.security,
        deviceName: request.deviceName,
        platform: request.platform,
      },
    ]);
    if (!approved) {
      throw new DeviceLinkError('REQUEST_CLOSED', 'this request is closed');
    }

    this.logger.log(`devices.link_approved userId=${userId} requestId=${id}`);
    await this.notifications.notifySecurityAlert(userId, {
      title: `${request.deviceName} can now use your Account`,
      body: "If this wasn't you, remove it in Settings, Keys & Recovery.",
    });
  }

  async decline(userId: string, id: string, now = new Date()): Promise<void> {
    const request = await this.store.findRequest(id);
    if (!request || request.userId !== userId) {
      throw new DeviceLinkError('REQUEST_NOT_FOUND', 'no such request');
    }
    await this.store.declineRequest(id, now);
    this.logger.log(`devices.link_declined userId=${userId} requestId=${id}`);
  }

  /**
   * Phones that approve for the Account. Before any second phone joined, the
   * one key the Account was made with, unnamed.
   */
  async list(userId: string): Promise<DeviceView[]> {
    const signer = await this.store.accountSigner(userId);
    if (!signer) return [];
    const active = await this.store.activeKeys(signer.subOrganizationId);
    if (active.length > 0) {
      return active.map((row) => ({
        id: row.id,
        name: row.deviceName,
        platform: row.platform,
        hardwarePublicKey: row.hardwarePublicKey,
        addedAt: row.addedAt.toISOString(),
      }));
    }
    return signer.firstKey
      ? [
          {
            id: 'first',
            name: null,
            platform: platformOf(signer.firstKey.security),
            hardwarePublicKey: signer.firstKey.hardwarePublicKey,
            addedAt: null,
          },
        ]
      : [];
  }

  async remove(userId: string, id: string, now = new Date()): Promise<void> {
    const signer = await this.requireSigner(userId);
    const active = await this.store.activeKeys(signer.subOrganizationId);
    const device = active.find((row) => row.id === id);
    if (!device) {
      throw new DeviceLinkError('DEVICE_NOT_FOUND', 'no such phone');
    }
    if (active.length < 2) {
      throw new DeviceLinkError('LAST_DEVICE', 'an Account keeps one phone');
    }

    const { keys } = await this.turnkey.consumerKeys(signer.subOrganizationId);
    if (keys.some((k) => k.publicKey === device.hardwarePublicKey)) {
      throw new DeviceLinkError(
        'KEY_STILL_PRESENT',
        'the phone key is still on the signer',
      );
    }

    if (
      !(await this.store.markRemoved(device.id, signer.subOrganizationId, now))
    ) {
      throw new DeviceLinkError('LAST_DEVICE', 'an Account keeps one phone');
    }
    this.logger.log(`devices.removed userId=${userId} deviceId=${device.id}`);
    await this.notifications.notifySecurityAlert(userId, {
      title: `${device.deviceName} was removed`,
      body: 'It can no longer approve for your Account.',
    });
  }

  private async requireSigner(userId: string) {
    const signer = await this.store.accountSigner(userId);
    if (!signer) {
      throw new DeviceLinkError('NO_ACCOUNT', 'no Account for this Consumer');
    }
    return signer;
  }
}

/** Only an iPhone attests from the Secure Enclave; the other two are Android. */
function platformOf(security: string | null): 'ios' | 'android' | null {
  if (security === 'secure_enclave') return 'ios';
  if (security === 'strongbox' || security === 'tee') return 'android';
  return null;
}
