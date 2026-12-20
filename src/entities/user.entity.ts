
import {
    Column,
    CreateDateColumn,
    Entity,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from 'typeorm';

export type UserRole = 'super_admin' | 'admin' | 'employee';

@Entity({ name: 'users' })
export class User {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column({
        type: 'varchar',
        length: 255,
        unique: true,
    })
    email: string;

    @Column({
        type: 'varchar',
        length: 120,
        nullable: true,
    })
    name: string | null;

    @Column({
        type: 'varchar',
        length: 32,
        default: 'employee',
    })
    role: UserRole;

    @Column({
        name: 'must_change_password',
        type: 'boolean',
        default: false,
    })
    mustChangePassword: boolean;

    @Column({
        name: 'token_version',
        type: 'int',
        default: 0,
    })
    tokenVersion: number;

    @Column({
        name: 'profile_picture',
        type: 'text',
        nullable: true,
    })
    profilePicture: string | null;

    @Column({
        name: 'password_hash',
        type: 'varchar',
        length: 255,
        select: false,
    })
    passwordHash: string;

    @CreateDateColumn({
        name: 'created_at',
        type: 'timestamptz',
    })
    createdAt: Date;

    @UpdateDateColumn({
        name: 'updated_at',
        type: 'timestamptz',
    })
    updatedAt: Date;
}
