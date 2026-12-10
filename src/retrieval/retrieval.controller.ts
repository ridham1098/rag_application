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
import { RetrieveDto } from './dto/retriev.dto';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CurrentUser,
  AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';

@Controller('retrieval')
@UseGuards(JwtAuthGuard)
export class RetrievalController {
  constructor(
    private readonly retrievalService: RetrievalService,
  ) { }

  @Post('search')
  async searchByQuery(
    @Body() dto: RetrieveDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.retrievalService.retrieve(
      dto,
      user.userId,
    );
  }

  @Get('search')
  async searchByQueryGet(
    @Query('query') query: string,
    @Query('topK', new DefaultValuePipe(5), ParseIntPipe)
    topK: number,
    @Query('documentId') documentId: string | undefined,
    @Query('minScore') minScore: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.retrievalService.retrieve(
      {
        query,
        topK,
        documentId,
        minScore: minScore !== undefined
          ? Number(minScore)
          : undefined,
      },
      user.userId,
    );
  }
}