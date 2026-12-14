import { z } from 'zod';

export const CreateLinkRequestSchema = z.object({
  platform: z.enum(['ios', 'android']),
  /** Base64: the App Attest object on iOS, the certificate chain on Android. */
  attestation: z.string().min(1),
  nonce: z.string().min(1),
  /** iOS only: the Secure Enclave key the attested challenge commits to. */
  hardwarePublicKey: z.string().min(1).optional(),
  deviceName: z.string().trim().min(1).max(60),
});

export type CreateLinkRequestDto = z.infer<typeof CreateLinkRequestSchema>;

/** The approving phone names itself, so the first link can list both phones. */
export const ApproveLinkRequestSchema = z.object({
  deviceName: z.string().trim().min(1).max(60),
  platform: z.enum(['ios', 'android']),
});

export type ApproveLinkRequestDto = z.infer<typeof ApproveLinkRequestSchema>;
