import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { RetrievalService } from './retrieval.service';
import { RetrievDto } from './dto/retriev.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@Controller('retrieval')
@UseGuards(JwtAuthGuard)
export class RetrievalController {
  constructor(
    private readonly retrievalService: RetrievalService,
  ) { }

  @Post('search')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async searchByQuery(
    @Body() dto: RetrievDto,
  ) {
    return this.retrievalService.retrieve(dto);
  }

  @Get('search')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async searchByQueryGet(
    @Query() dto: RetrievDto,
  ) {
    return this.retrievalService.retrieve(dto);
  }
}