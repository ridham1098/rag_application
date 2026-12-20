
import { Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class RetrievDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  query: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  topK?: number;

  @IsOptional()
  @IsUUID()
  documentId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-1)
  @Max(1)
  minScore?: number;
}

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
  embeddingModel: string;
  metadata: Record<string, unknown>;
  filename: string;
  mimeType: string | null;
  distance: number;
  score: number;
  keywordScore?: number;
  rrfScore?: number;
  citationNumber: number;
}

export interface RetrievalResult {
  query: string;
  topK: number;
  totalFound: number;
  chunks: RetrievedChunk[];
}
