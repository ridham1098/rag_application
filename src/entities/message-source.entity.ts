import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Chunk } from './chunk.entity';
import { Message } from './message.entity';

@Entity({ name: 'message_sources' })
export class MessageSource {
  @PrimaryColumn({ name: 'message_id', type: 'uuid' })
  messageId: string;

  @PrimaryColumn({ name: 'chunk_id', type: 'uuid' })
  chunkId: string;

  @ManyToOne(() => Message, (message) => message.sources, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'message_id' })
  message: Message;


  @ManyToOne(() => Chunk, (chunk) => chunk.messageSources, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'chunk_id' })
  chunk: Chunk;

  @Column({ name: 'citation_number', type: 'int' })
  citationNumber: number;

  @Column({ type: 'real', nullable: true })
  score: number | null;
}
