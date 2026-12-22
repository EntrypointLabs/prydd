import { SendLimitsModule } from '../transfer/send-limits';
import { TurnkeyModule } from '../turnkey/turnkey.module';
import { EARN_RECORDS, DrizzleEarnRecords } from './earn-records';
import { DbModule } from '../db/db.module';
import { Module } from '@nestjs/common';
import { SolanaModule } from '../solana/solana.module';
import { PricesModule } from '../prices/prices.module';
import { TokensModule } from '../tokens/tokens.module';
import { SpendModule } from '../account/spend.module';
import { SettlementAuthorityModule } from '../settlement/settlement-authority.module';
import { Web3SwapChain } from '../swap/swap-chain.web3';
import { EarnController } from './earn.controller';
import { EarnService } from './earn.service';
import { EarnSnapshotJob } from './earn-snapshot.job';
import { DrizzleJarRecords, JAR_RECORDS } from './jar-records';
import { JarsController } from './jars.controller';
import { JarsService } from './jars.service';
@Module({
  imports: [
    SendLimitsModule,
    SpendModule,
    SolanaModule,
    SettlementAuthorityModule,
    TurnkeyModule,
    DbModule,
    PricesModule,
    TokensModule,
  ],
  controllers: [EarnController, JarsController],
  providers: [
    EarnService,
    EarnSnapshotJob,
    Web3SwapChain,
    JarsService,
    { provide: EARN_RECORDS, useClass: DrizzleEarnRecords },
    { provide: JAR_RECORDS, useClass: DrizzleJarRecords },
  ],
  exports: [EarnService],
})
export class EarnModule {}
