import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  UseGuards,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';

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
  async searchByQuery(
    @Body() dto: RetrievDto,
  ) {
    return this.retrievalService.retrieve(dto);
  }

  @Get('search')
  async searchByQueryGet(
    @Query('query') query: string,
    @Query('topK', new DefaultValuePipe(5), ParseIntPipe)
    topK: number,
    @Query('documentId') documentId: string | undefined,
    @Query('minScore') minScore: string | undefined,
  ) {
    return this.retrievalService.retrieve({
      query,
      topK,
      documentId,
      minScore: minScore !== undefined
        ? Number(minScore)
        : undefined,
    });
  }
}