import { Module } from '@nestjs/common';

import { JupiterSwapTokensAdapter } from './jupiter-swap-tokens.adapter';
import { SWAP_TOKEN_DIRECTORY } from './swap-tokens.interface';

@Module({
  providers: [
    { provide: SWAP_TOKEN_DIRECTORY, useClass: JupiterSwapTokensAdapter },
  ],
  exports: [SWAP_TOKEN_DIRECTORY],
})
export class SwapTokensModule {}
