
import {
  Body,
  Controller,
  Post,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { type AuthenticatedUser } from '../auth/strategies/jwt.strategy';

import { GenerateAnswerDto } from './dto/generate-answer.dto';

import {
  GenerationService,
  type GenerateAnswerResult,
} from './generation.service';

@Controller('generation')
@UseGuards(JwtAuthGuard)
export class GenerationController {
  constructor(
    private readonly generationService: GenerationService,
  ) { }

  @Post('answer')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UsePipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  )
  generateAnswer(
    @Body() dto: GenerateAnswerDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<GenerateAnswerResult> {
    return this.generationService.generateAnswer({
      query: dto.query,
      topK: dto.topK,
      documentId: dto.documentId,
      minScore: dto.minScore,
      temperature: dto.temperature,
      userId: user.userId,
    });
  }
}
