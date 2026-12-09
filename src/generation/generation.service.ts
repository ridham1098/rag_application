import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type RetrievedChunk } from '../retrieval/dto/retriev.dto';

export const DEFAULT_LLM_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_LLM_MODEL = 'gpt-4o-mini';
export const DEFAULT_LLM_TEMPERATURE = 0.2;
export const DEFAULT_LLM_TIMEOUT_MS = 60_000;
export const NO_CONTEXT_FALLBACK_ANSWER =
  'I could not find relevant information in the uploaded documents to answer your question.';

const DEFAULT_SYSTEM_PROMPT = [
  'You are a helpful RAG assistant.',
  'Answer the user question using ONLY the provided context chunks.',
  'Cite supporting sources inline using bracketed citation numbers like [1] or [2] that match the provided context.',
  'If the provided context does not contain enough information to answer the question, state that clearly instead of guessing.',
].join(' ');

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenerateAnswerInput {
  query: string;
  chunks: readonly RetrievedChunk[];
  history?: readonly ChatHistoryMessage[];
  systemPrompt?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  allowEmptyContext?: boolean;
}

export interface GenerationCitation {
  citationNumber: number;
  chunkId: string;
  documentId: string;
  filename: string;
  pageNumber: number | null;
  score: number;
}

export interface GenerationUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface GenerateAnswerResult {
  answer: string;
  model: string;
  citations: GenerationCitation[];
  usage?: GenerationUsage;
}

interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: {
    message?: string;
  };
  detail?: string;
}

@Injectable()
export class GenerationService {
  private readonly logger = new Logger(GenerationService.name);

  constructor(private readonly configService: ConfigService) {}

  /**
   * Generates a grounded answer from retrieved chunks (and optional chat history)
   * using an OpenAI-compatible chat completions API.
   */
  async generateAnswer(
    input: GenerateAnswerInput,
  ): Promise<GenerateAnswerResult> {
    if (
      !input ||
      typeof input.query !== 'string' ||
      input.query.trim().length === 0
    ) {
      throw new BadRequestException('query must be a non-empty string.');
    }

    if (!Array.isArray(input.chunks)) {
      throw new BadRequestException('chunks must be an array.');
    }

    const query = input.query.trim();
    const temperature = this.resolveTemperature(input.temperature);
    const maxTokens = this.resolveMaxTokens(input.maxTokens);
    const model = this.resolveModel(input.model);
    const citations = this.mapCitations(input.chunks);

    if (input.chunks.length === 0 && !input.allowEmptyContext) {
      return {
        answer: NO_CONTEXT_FALLBACK_ANSWER,
        model,
        citations: [],
      };
    }

    const messages = this.buildMessages(
      query,
      input.chunks,
      input.history,
      input.systemPrompt,
    );

    const payload = await this.requestChatCompletion({
      model,
      messages,
      temperature,
      maxTokens,
    });

    const rawAnswer = payload.choices?.[0]?.message?.content;
    const answer = typeof rawAnswer === 'string' ? rawAnswer.trim() : '';
    if (!answer) {
      throw new BadGatewayException(
        'LLM API returned an empty completion response.',
      );
    }

    const usage = payload.usage
      ? {
          ...(payload.usage.prompt_tokens !== undefined
            ? { promptTokens: payload.usage.prompt_tokens }
            : {}),
          ...(payload.usage.completion_tokens !== undefined
            ? { completionTokens: payload.usage.completion_tokens }
            : {}),
          ...(payload.usage.total_tokens !== undefined
            ? { totalTokens: payload.usage.total_tokens }
            : {}),
        }
      : undefined;

    return {
      answer,
      model: payload.model?.trim() || model,
      citations,
      ...(usage ? { usage } : {}),
    };
  }

  private buildMessages(
    query: string,
    chunks: readonly RetrievedChunk[],
    history: readonly ChatHistoryMessage[] = [],
    customSystemPrompt?: string,
  ): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
    const systemPrompt =
      customSystemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT;

    const messages: Array<{
      role: 'system' | 'user' | 'assistant';
      content: string;
    }> = [{ role: 'system', content: systemPrompt }];

    for (const item of history) {
      if (item.content && item.content.trim().length > 0) {
        messages.push({
          role: item.role,
          content: item.content.trim(),
        });
      }
    }

    const contextBlock =
      chunks.length > 0
        ? chunks
            .map((chunk) => {
              const pageInfo =
                chunk.pageNumber !== null ? ` (page ${chunk.pageNumber})` : '';
              return `[${chunk.citationNumber}] Source: ${chunk.filename}${pageInfo}\n${chunk.content}`;
            })
            .join('\n\n')
        : 'No context chunks provided.';

    const userContent = `Context:\n${contextBlock}\n\nQuestion:\n${query}`;
    messages.push({ role: 'user', content: userContent });

    return messages;
  }

  private mapCitations(
    chunks: readonly RetrievedChunk[],
  ): GenerationCitation[] {
    return chunks.map((chunk) => ({
      citationNumber: chunk.citationNumber,
      chunkId: chunk.chunkId,
      documentId: chunk.documentId,
      filename: chunk.filename,
      pageNumber: chunk.pageNumber,
      score: chunk.score,
    }));
  }

  private resolveModel(override?: string): string {
    const trimmedOverride = override?.trim();
    if (trimmedOverride) {
      return trimmedOverride;
    }

    const configured =
      this.configService.get<string>('LLM_MODEL')?.trim() ||
      this.configService.get<string>('OPENAI_MODEL')?.trim();

    return configured && configured.length > 0 ? configured : DEFAULT_LLM_MODEL;
  }

  private resolveTemperature(temperature?: number): number {
    if (temperature === undefined) {
      return DEFAULT_LLM_TEMPERATURE;
    }
    if (
      typeof temperature !== 'number' ||
      !Number.isFinite(temperature) ||
      temperature < 0 ||
      temperature > 2
    ) {
      throw new BadRequestException(
        'temperature must be a finite number between 0 and 2.',
      );
    }
    return temperature;
  }

  private resolveMaxTokens(maxTokens?: number): number | undefined {
    if (maxTokens === undefined) {
      return undefined;
    }
    if (!Number.isInteger(maxTokens) || maxTokens < 1) {
      throw new BadRequestException('maxTokens must be a positive integer.');
    }
    return maxTokens;
  }

  private resolveApiKey(): string {
    const apiKey =
      this.configService.get<string>('LLM_API_KEY')?.trim() ||
      this.configService.get<string>('OPENAI_API_KEY')?.trim() ||
      this.configService.get<string>('GROQ_API_KEY')?.trim() ||
      this.configService.get<string>('OPENROUTER_API_KEY')?.trim();

    if (!apiKey) {
      throw new InternalServerErrorException(
        'LLM_API_KEY (or OPENAI_API_KEY / GROQ_API_KEY) is not configured.',
      );
    }

    return apiKey;
  }

  private resolveBaseUrl(): string {
    const raw =
      this.configService.get<string>('LLM_BASE_URL')?.trim() ||
      this.configService.get<string>('OPENAI_BASE_URL')?.trim() ||
      DEFAULT_LLM_BASE_URL;

    return raw.replace(/\/+$/, '');
  }

  private resolveTimeoutMs(): number {
    const rawTimeout = this.configService.get<string>('LLM_TIMEOUT_MS');
    if (!rawTimeout) {
      return DEFAULT_LLM_TIMEOUT_MS;
    }
    const parsed = Number(rawTimeout);
    return Number.isFinite(parsed) && parsed > 0
      ? parsed
      : DEFAULT_LLM_TIMEOUT_MS;
  }

  private async requestChatCompletion(params: {
    model: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    temperature: number;
    maxTokens?: number;
  }): Promise<ChatCompletionResponse> {
    const apiKey = this.resolveApiKey();
    const baseUrl = this.resolveBaseUrl();
    const timeoutMs = this.resolveTimeoutMs();

    let response: Response;
    try {
      response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: params.model,
          messages: params.messages,
          temperature: params.temperature,
          ...(params.maxTokens !== undefined
            ? { max_tokens: params.maxTokens }
            : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to reach LLM API: ${message}`);
      throw new BadGatewayException(`Failed to reach LLM API: ${message}`);
    }

    let payload: ChatCompletionResponse;
    try {
      payload = (await response.json()) as ChatCompletionResponse;
    } catch {
      throw new BadGatewayException(
        `LLM API returned invalid JSON (HTTP ${response.status}).`,
      );
    }

    if (!response.ok) {
      const upstreamMessage =
        payload.error?.message ??
        payload.detail ??
        `HTTP ${response.status}`;
      this.logger.error(
        `LLM API returned error (${response.status}): ${upstreamMessage}`,
      );
      throw new BadGatewayException(`LLM API error: ${upstreamMessage}`);
    }

    return payload;
  }
}
