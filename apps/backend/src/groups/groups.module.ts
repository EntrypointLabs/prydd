import { Module } from '@nestjs/common';
import { SpendModule } from '../account/spend.module';
import { DbModule } from '../db/db.module';
import { NamesModule } from '../names/names.module';
import { PreparedModule } from '../prepared/prepared.module';
import { SettlementAuthorityModule } from '../settlement/settlement-authority.module';
import { SolanaModule } from '../solana/solana.module';
import { SendLimitsModule } from '../transfer/send-limits';
import { TransferModule } from '../transfer/transfer.module';
import { DrizzleGroupRecords, GROUP_RECORDS } from './group-records';
import { GROUPS_CHAIN } from './groups-chain';
import { Web3GroupsChain } from './groups-chain.web3';
import { GroupsController } from './groups.controller';
import { GroupsService } from './groups.service';

@Module({
  imports: [
    DbModule,
    SpendModule,
    SettlementAuthorityModule,
    SolanaModule,
    PreparedModule,
    NamesModule,
    TransferModule,
    SendLimitsModule,
  ],
  controllers: [GroupsController],
  providers: [
    GroupsService,
    { provide: GROUP_RECORDS, useClass: DrizzleGroupRecords },
    { provide: GROUPS_CHAIN, useClass: Web3GroupsChain },
  ],
})
export class GroupsModule {}
