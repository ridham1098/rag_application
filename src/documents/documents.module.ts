import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChunkingModule } from '../chunking/chunking.module';
import { DocumentProcessingModule } from '../document-processing/document-processing.module';
import { Chunk, Document } from '../entities';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Document, Chunk]),
    DocumentProcessingModule,
    ChunkingModule,
  ],
  controllers: [DocumentsController],
  providers: [DocumentsService],
  exports: [DocumentsService],
})
export class DocumentsModule { }
