
import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Document } from './document.entity';
import { MessageSource } from './message-source.entity';

@Entity({ name: 'chunks' })
export class Chunk {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'document_id', type: 'uuid' })
  documentId: string;

  @ManyToOne(() => Document, (document) => document.chunks, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'document_id' })
  document: Document;

  @Column({ name: 'chunk_index', type: 'int' })
  chunkIndex: number;

  @Column({ name: 'page_number', type: 'int', nullable: true })
  pageNumber: number | null;

  @Column({ type: 'text' })
  content: string;

  @Column({ type: 'vector', length: 1024, nullable: true })
  embedding: string | number[] | null;

  @Column({ name: 'embedding_model', type: 'text' })
  embeddingModel: string;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  metadata: Record<string, unknown>;

  @OneToMany(() => MessageSource, (messageSource) => messageSource.chunk)
  messageSources: MessageSource[];
}
