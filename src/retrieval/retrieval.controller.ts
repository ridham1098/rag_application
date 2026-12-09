
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { RetrievDto, type RetrievalResult } from './dto/retriev.dto';
import { RetrievalService } from './retrieval.service';

@Controller('retrieval')
export class RetrievalController {
  constructor(private readonly retrievalService: RetrievalService) { }

  @Post('search')
  search(@Body() dto: RetrievDto): Promise<RetrievalResult> {
    return this.retrievalService.retrieve(dto);
  }

  @Get('search')
  searchByQuery(
    @Query('query') query: string,
    @Query('topK', new ParseIntPipe({ optional: true })) topK?: number,
    @Query('documentId', new ParseUUIDPipe({ optional: true }))
    documentId?: string,
    @Query('minScore') minScoreRaw?: string,
  ): Promise<RetrievalResult> {
    let minScore: number | undefined;

    if (minScoreRaw !== undefined) {
      const parsed = Number(minScoreRaw);

      if (minScoreRaw.trim().length === 0 || !Number.isFinite(parsed)) {
        throw new BadRequestException(
          'minScore must be a finite number between -1 and 1.',
        );
      }

      minScore = parsed;
    }

    return this.retrievalService.retrieve({
      query,
      topK,
      documentId,
      minScore,
    });
  }
}
