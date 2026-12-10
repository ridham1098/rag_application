
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { RetrievalModule } from '../retrieval/retrieval.module';
import { GenerationController } from './generation.controller';
import { GenerationService } from './generation.service';

@Module({
  imports: [
    ConfigModule,
    RetrievalModule,
  ],
  controllers: [
    GenerationController,
  ],
  providers: [
    GenerationService,
  ],
  exports: [
    GenerationService,
  ],
})
export class GenerationModule { }
