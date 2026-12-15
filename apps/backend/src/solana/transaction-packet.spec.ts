import { Logger } from '@nestjs/common';
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { TransactionSizeError } from '@prydd/smart-account';
import { compilePricedPacket, encodePacket } from './transaction-packet';
import {
  sendRawTransactionViaConnection,
  resendRawTransactionViaConnection,
} from './web3-connection';

const payerKey = Keypair.generate().publicKey;
const recentBlockhash = Keypair.generate().publicKey.toBase58();
const programId = Keypair.generate().publicKey;
const payload = (bytes: number) =>
  new TransactionInstruction({
    programId,
    keys: [],
    data: Buffer.alloc(bytes),
  });
const tx = (bytes: number) =>
  new VersionedTransaction(
    new TransactionMessage({
      payerKey,
      recentBlockhash,
      instructions: [payload(bytes)],
    }).compileToV0Message(),
  );
const dataLength = (target: number) =>
  target - tx(256).serialize().length + 256;

describe('transaction size boundaries', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('warns once above 1150 bytes without logging the wire', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    encodePacket(tx(dataLength(1150)), 'example');
    expect(warn).not.toHaveBeenCalled();
    encodePacket(tx(dataLength(1151)), 'example');
    encodePacket(tx(dataLength(1151)), 'example');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'transaction.near_limit builder=example bytes=1151 remaining=81',
    );
  });
  it('never strips a required heap request to make room', () => {
    const heap = ComputeBudgetProgram.requestHeapFrame({ bytes: 256 * 1024 });
    expect(() =>
      compilePricedPacket('provisioning', payerKey, recentBlockhash, [
        heap,
        payload(dataLength(1216)),
      ]),
    ).toThrow(/packet limit/);
  });
  it.each([sendRawTransactionViaConnection, resendRawTransactionViaConnection])(
    'blocks an oversized RPC send or retry before network I/O',
    async (send) => {
      const sendRawTransaction = jest.fn();
      const rpc = { sendRawTransaction } as unknown as Connection;
      await expect(
        send(rpc, Buffer.alloc(1233).toString('base64')),
      ).rejects.toThrow(TransactionSizeError);
      expect(sendRawTransaction).not.toHaveBeenCalled();
    },
  );
});
