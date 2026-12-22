import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { InjectPosition } from './project-script-config.entity';

export type ScriptVariableDefinition = {
  key: string;
  label: string;
};

@Entity({ name: 'script_library' })
export class ScriptLibrary {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 100, unique: true })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  // Persisted by ScriptCategoryStore so this can ship without production DDL privileges.
  category!: string;

  @Column({ type: 'text' })
  scriptContent!: string;

  @Column({ type: 'simple-json', nullable: true })
  scriptVariables!: ScriptVariableDefinition[] | null;

  @Column({ type: 'varchar', length: 20, default: 'head-end' })
  defaultInjectPosition!: InjectPosition;

  @Column({ type: 'boolean', default: false })
  defaultEnabled!: boolean;

  // Retained only as a legacy schema mapping; script visibility is no longer configurable.
  @Column({ type: 'boolean', default: true })
  isPublic!: boolean;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
