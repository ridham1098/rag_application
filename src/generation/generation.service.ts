
import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Groq from 'groq-sdk';

import { type RetrievedChunk } from '../retrieval/dto/retriev.dto';
import { RetrievalService } from '../retrieval/retrieval.service';

export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';
export const DEFAULT_GENERATION_TEMPERATURE = 0.2;
export const DEFAULT_MAX_COMPLETION_TOKENS = 2048;

export const MAX_CONTEXT_CHARS = 24_000;
export const MAX_HISTORY_MESSAGES = 20;
export const MAX_HISTORY_MESSAGE_CHARS = 4_000;

export const NO_RELEVANT_CHUNKS_ANSWER =
  'I could not find relevant information in the uploaded documents.';

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenerateAnswerOptions {
  query: string;
  userId: string;
  topK?: number;
  documentId?: string;
  minScore?: number;
  temperature?: number;
  history?: readonly ChatHistoryMessage[];
}

export interface GenerationSource {
  citationNumber: number;
  chunkId: string;
  documentId: string;
  filename: string;
  content: string;
  score: number;
  keywordScore?: number;
  rrfScore?: number;
  pageNumber: number | null;
}

export interface GenerationUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface GenerateAnswerResult {
  query: string;
  answer: string;
  model?: string;
  sources: GenerationSource[];
  usage?: GenerationUsage;
}

type CitedChunk = RetrievedChunk & {
  citationNumber: number;
};

@Injectable()
export class GenerationService {
  private readonly logger = new Logger(GenerationService.name);
  private readonly groq: Groq | null;
  private readonly model: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly retrievalService: RetrievalService,
  ) {
    const apiKey = this.configService
      .get<string>('GROQ_API_KEY')
      ?.trim();

    this.groq = apiKey ? new Groq({ apiKey }) : null;

    this.model =
      this.configService.get<string>('GROQ_MODEL')?.trim() ||
      DEFAULT_GROQ_MODEL;
  }

  async generateAnswer(
    options: GenerateAnswerOptions,
  ): Promise<GenerateAnswerResult> {
    if (
      !options ||
      typeof options.query !== 'string' ||
      options.query.trim().length === 0
    ) {
      throw new BadRequestException(
        'query must be a non-empty string.',
      );
    }

    if (
      typeof options.userId !== 'string' ||
      options.userId.trim().length === 0
    ) {
      throw new UnauthorizedException(
        'Authenticated user is required.',
      );
    }

    const query = options.query.trim();

    const topK = options.topK ?? 5;
    const temperature = this.resolveTemperature(
      options.temperature,
    );

    const configuredMinScore = this.configService?.get<string | number>(
      'RETRIEVAL_MIN_SCORE',
    );
    const resolvedMinScore =
      options.minScore !== undefined
        ? options.minScore
        : configuredMinScore !== undefined &&
          configuredMinScore !== null &&
          !(
            typeof configuredMinScore === 'string' &&
            configuredMinScore.trim().length === 0
          )
          ? typeof configuredMinScore === 'number'
            ? configuredMinScore
            : Number(configuredMinScore.trim())
          : undefined;

    // Retrieve across shared completed Knowledge Base documents.
    const retrievalResult = await this.retrievalService.retrieve({
      query,
      topK,
      documentId: options.documentId,
      minScore: resolvedMinScore,
    });

    if (retrievalResult.chunks.length === 0) {
      return {
        query,
        answer: NO_RELEVANT_CHUNKS_ANSWER,
        model: this.model,
        sources: [],
      };
    }

    if (!this.groq) {
      throw new InternalServerErrorException(
        'GROQ_API_KEY is missing in environment variables.',
      );
    }

    const includedChunks = this.selectChunksWithinBudget(
      retrievalResult.chunks,
    );

    const context = this.formatContext(includedChunks);
    const historyMessages = this.prepareHistory(options.history);

    try {
      const completion =
        await this.groq.chat.completions.create({
          model: this.model,
          temperature,
          max_completion_tokens:
            DEFAULT_MAX_COMPLETION_TOKENS,
          messages: [
            {
              role: 'system',
              content: [
                'You are a helpful document question-answering assistant.',
                "Answer the user's current question using ONLY the provided document context.",
                'Use conversation history only to understand references and follow-up questions.',
                'Conversation history is not a source of factual information.',
                'Rules:',
                '1. Do not invent facts outside the document context.',
                '2. If the answer is unavailable, clearly say so and do NOT include any citations.',
                '3. Cite supporting sources using [1], [2], etc. Write separate brackets like [1] [2] instead of [1, 2].',
                '4. Only use citation numbers present in the context.',
                '5. Put the citation at the end of each sentence or bullet it supports, never on a separate line. Use only numbers present in the context.', '8. Do not generate a long summary unless the user asks for one.',
                '9. Never invent numbers, dates, policies, or facts.',
                '10. For broad topic questions, cover every relevant point found in the context.', '11. Include only information relevant to the current question.',
                '12. Use simple, natural language.',
                '13. Do not create Markdown tables unless the user explicitly requests them.',
                '14. Cite every factual claim using the available source citations.',
                '15. Always answer in English, even if the question is written in another language.',
                '16. Preserve qualifiers such as "may", "illustrative" and "subject to law".',
                '17. Cite only the source that directly supports each claim.',
              ].join('\n'),
            },
            ...historyMessages,
            {
              role: 'user',
              content:
                `Document Context:\n\n${context}\n\n` +
                `Current User Question:\n${query}`,
            },
          ],
        });

      const rawAnswer =
        completion.choices[0]?.message?.content?.trim();

      if (!rawAnswer) {
        throw new BadGatewayException(
          'Groq returned an empty response.',
        );
      }

      const validatedAnswer = this.validateCitations(
        rawAnswer,
        includedChunks,
      );
      if (this.isNotFoundAnswer(validatedAnswer)) {
        return {
          query,
          answer: validatedAnswer.replace(/\s*\[(\d+)\]/g, '').trim(),
          model: this.model,
          sources: [],
        };
      }
      const { answer, citedChunks } = this.remapCitedSources(
        validatedAnswer,
        includedChunks,
      );

      const usage = completion.usage
        ? {
          ...(completion.usage.prompt_tokens !== undefined
            ? {
              promptTokens:
                completion.usage.prompt_tokens,
            }
            : {}),
          ...(completion.usage.completion_tokens !== undefined
            ? {
              completionTokens:
                completion.usage.completion_tokens,
            }
            : {}),
          ...(completion.usage.total_tokens !== undefined
            ? {
              totalTokens:
                completion.usage.total_tokens,
            }
            : {}),
        }
        : undefined;

      return {
        query,
        answer,
        model: this.model,
        sources: citedChunks.map((chunk) => ({
          citationNumber: chunk.citationNumber,
          chunkId: chunk.chunkId,
          documentId: chunk.documentId,
          filename: chunk.filename,
          content: chunk.content,
          score: chunk.score,
          ...(chunk.keywordScore !== undefined
            ? { keywordScore: chunk.keywordScore }
            : {}),
          ...(chunk.rrfScore !== undefined
            ? { rrfScore: chunk.rrfScore }
            : {}),
          pageNumber: chunk.pageNumber,
        })),
        ...(usage ? { usage } : {}),
      };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      const message =
        error instanceof Error
          ? error.message
          : String(error);

      this.logger.error(
        `Failed to generate answer using Groq: ${message}`,
        error instanceof Error ? error.stack : undefined,
      );

      throw new BadGatewayException(
        'Failed to generate answer using Groq.',
      );
    }
  }

  private resolveTemperature(
    temperature?: number,
  ): number {
    const value =
      temperature ?? DEFAULT_GENERATION_TEMPERATURE;

    if (
      !Number.isFinite(value) ||
      value < 0 ||
      value > 2
    ) {
      throw new BadRequestException(
        'Temperature must be between 0 and 2.',
      );
    }

    return value;
  }

  private selectChunksWithinBudget(
    chunks: RetrievedChunk[],
  ): CitedChunk[] {
    const selected: CitedChunk[] = [];
    let totalChars = 0;

    for (const chunk of chunks) {
      const citationNumber = selected.length + 1;

      const formattedChunk = this.formatSingleChunk(
        chunk,
        citationNumber,
      );

      if (
        totalChars + formattedChunk.length >
        MAX_CONTEXT_CHARS
      ) {
        continue;
      }

      selected.push({
        ...chunk,
        citationNumber,
      });

      totalChars += formattedChunk.length;
    }

    return selected;
  }

  private formatContext(chunks: CitedChunk[]): string {
    return chunks
      .map((chunk) =>
        this.formatSingleChunk(
          chunk,
          chunk.citationNumber,
        ),
      )
      .join('\n\n');
  }

  private formatSingleChunk(
    chunk: RetrievedChunk,
    citationNumber: number,
  ): string {
    return [
      `[${citationNumber}]`,
      `Filename: ${chunk.filename}`,
      `Page: ${chunk.pageNumber ?? 'Unknown'}`,
      `Content:\n${chunk.content}`,
    ].join('\n');
  }

  private prepareHistory(
    history?: readonly ChatHistoryMessage[],
  ): ChatHistoryMessage[] {
    if (!Array.isArray(history)) {
      return [];
    }

    return history
      .filter(
        (message) =>
          message &&
          (message.role === 'user' ||
            message.role === 'assistant') &&
          typeof message.content === 'string' &&
          message.content.trim().length > 0,
      )
      .slice(-MAX_HISTORY_MESSAGES)
      .map((message) => ({
        role: message.role,
        content: message.content
          .trim()
          .slice(0, MAX_HISTORY_MESSAGE_CHARS),
      }));
  }

  private validateCitations(
    answer: string,
    chunks: CitedChunk[],
  ): string {
    const validCitations = new Set(
      chunks.map((chunk) => chunk.citationNumber),
    );

    return answer
      .replace(/【(\d+)】/g, '[$1]')
      .replace(/\[(\d+(?:\s*,\s*\d+)+)\]/g, (_match, group: string) =>
        group
          .split(',')
          .map((part) => `[${part.trim()}]`)
          .join(' '),
      )
      .replace(
        /\[(\d+)\]/g,
        (match, citationNumber: string) => {
          return validCitations.has(Number(citationNumber))
            ? match
            : '';
        },
      );
  }

  private isNotFoundAnswer(answer: string): boolean {
    const plain = answer.replace(/\[(\d+)\]/g, '').trim().toLowerCase();
    return (
      plain.length < 220 &&
      /(could not find relevant information|do not have that information|don't have that information|provided documents do not contain|not specified in the (provided )?documents|not mentioned in the (provided )?documents|no information (available|found|about that)|cannot find (the )?answer in the)/.test(
        plain,
      )
    );
  }

  private remapCitedSources(
    answer: string,
    chunks: CitedChunk[],
  ): { answer: string; citedChunks: CitedChunk[] } {
    const chunkByCitation = new Map<number, CitedChunk>(
      chunks.map((chunk) => [chunk.citationNumber, chunk]),
    );
    const oldToNew = new Map<number, number>();
    const citedChunks: CitedChunk[] = [];

    const remappedAnswer = answer.replace(
      /\[(\d+)\]/g,
      (_match, rawNum: string) => {
        const oldNum = Number(rawNum);
        const chunk = chunkByCitation.get(oldNum);
        if (!chunk) {
          return '';
        }

        let newNum = oldToNew.get(oldNum);
        if (newNum === undefined) {
          newNum = citedChunks.length + 1;
          oldToNew.set(oldNum, newNum);
          citedChunks.push({
            ...chunk,
            citationNumber: newNum,
          });
        }

        return `[${newNum}]`;
      },
    );

    return { answer: remappedAnswer, citedChunks };
  }
}
