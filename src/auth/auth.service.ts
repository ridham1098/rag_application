
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';

import { User, type UserRole } from '../entities';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateProfileNameDto } from './dto/update-profile-name.dto';
import { UpdateProfilePictureDto } from './dto/update-profile-picture.dto';
import { type AuthenticatedUser } from './strategies/jwt.strategy';

const VALID_USER_ROLES: readonly UserRole[] = [
    'super_admin',
    'admin',
    'employee',
];

const DUMMY_PASSWORD_HASH =
    '$2b$12$C6UzMDM.H6dfI/f/IKxGhu6c2aT1nV2z5G8L0j3N4R7s9X1w2Y3Z4';

@Injectable()
export class AuthService {
    constructor(
        @InjectRepository(User)
        private readonly userRepository: Repository<User>,
        private readonly jwtService: JwtService,
    ) { }

    async register(dto: RegisterDto) {
        const email = dto.email.trim().toLowerCase();

        const existingUser = await this.userRepository.findOne({
            where: { email },
        });

        if (existingUser) {
            throw new ConflictException('Email already registered');
        }

        const passwordHash = await bcrypt.hash(dto.password, 12);
        const role = this.resolveRoleForNewUser(email);
        const name = dto.name?.trim() || null;

        const user = this.userRepository.create({
            email,
            name,
            passwordHash,
            role,
            mustChangePassword: false,
        });

        const savedUser = await this.userRepository.save(user);

        return {
            message: 'User registered successfully',
            user: {
                id: savedUser.id,
                email: savedUser.email,
                name: savedUser.name ?? null,
                role: this.resolveEffectiveRole(savedUser),
                mustChangePassword: Boolean(savedUser.mustChangePassword),
                profilePicture: savedUser.profilePicture ?? null,
            },
        };
    }

    async login(dto: LoginDto) {
        const email = dto.email.trim().toLowerCase();

        const user = await this.userRepository
            .createQueryBuilder('user')
            .addSelect('user.passwordHash')
            .where('user.email = :email', { email })
            .getOne();

        if (!user) {
            await bcrypt.compare(dto.password, DUMMY_PASSWORD_HASH);
            throw new UnauthorizedException('Invalid email or password');
        }

        const passwordMatches = await bcrypt.compare(
            dto.password,
            user.passwordHash,
        );

        if (!passwordMatches) {
            throw new UnauthorizedException('Invalid email or password');
        }

        const effectiveRole = this.resolveEffectiveRole(user);

        const payload = {
            sub: user.id,
            email: user.email,
            role: effectiveRole,
            tokenVersion: user.tokenVersion ?? 0,
        };

        const accessToken = await this.jwtService.signAsync(payload);

        return {
            message: 'Login successful',
            accessToken,
            tokenType: 'Bearer',
            user: {
                id: user.id,
                email: user.email,
                name: user.name ?? null,
                role: effectiveRole,
                mustChangePassword: Boolean(user.mustChangePassword),
                profilePicture: user.profilePicture ?? null,
            },
        };
    }

    async changePassword(userId: string, dto: ChangePasswordDto) {
        if (!dto.newPassword || dto.newPassword.length < 8) {
            throw new BadRequestException(
                'New password must be at least 8 characters long.',
            );
        }

        const user = await this.userRepository
            .createQueryBuilder('user')
            .addSelect('user.passwordHash')
            .where('user.id = :id', { id: userId })
            .getOne();

        if (!user) {
            throw new UnauthorizedException('User not found.');
        }

        const currentMatches = await bcrypt.compare(
            dto.currentPassword,
            user.passwordHash,
        );

        if (!currentMatches) {
            throw new UnauthorizedException('Current password is incorrect.');
        }

        const reusingCurrent = await bcrypt.compare(
            dto.newPassword,
            user.passwordHash,
        );

        if (reusingCurrent) {
            throw new BadRequestException(
                'New password must be different from your current password.',
            );
        }

        user.passwordHash = await bcrypt.hash(dto.newPassword, 12);
        user.mustChangePassword = false;
        user.tokenVersion = (user.tokenVersion ?? 0) + 1;
        const saved = await this.userRepository.save(user);
        const effectiveRole = this.resolveEffectiveRole(saved);

        const accessToken = await this.jwtService.signAsync({
            sub: saved.id,
            email: saved.email,
            role: effectiveRole,
            tokenVersion: saved.tokenVersion,
        });

        return {
            message: 'Password updated successfully',
            accessToken,
            tokenType: 'Bearer',
            user: {
                id: saved.id,
                email: saved.email,
                name: saved.name ?? null,
                role: effectiveRole,
                mustChangePassword: false,
                profilePicture: saved.profilePicture ?? null,
            },
        };
    }

    async getProfile(userId: string) {
        const user = await this.userRepository.findOne({
            where: { id: userId },
        });

        if (!user) {
            throw new UnauthorizedException('User not found.');
        }

        return {
            id: user.id,
            email: user.email,
            name: user.name ?? null,
            role: this.resolveEffectiveRole(user),
            mustChangePassword: Boolean(user.mustChangePassword),
            profilePicture: user.profilePicture ?? null,
        };
    }

    async logout(userId: string) {
        const user = await this.userRepository.findOne({
            where: { id: userId },
        });

        if (!user) {
            throw new UnauthorizedException('User not found.');
        }

        user.tokenVersion = (user.tokenVersion ?? 0) + 1;
        await this.userRepository.save(user);

        return { message: 'Logged out successfully' };
    }

    async updateProfileName(
        userId: string,
        dto: UpdateProfileNameDto,
    ) {
        const trimmedName = dto.name?.trim();
        if (!trimmedName) {
            throw new BadRequestException('Name cannot be empty.');
        }

        const user = await this.userRepository.findOne({
            where: { id: userId },
        });

        if (!user) {
            throw new NotFoundException('User not found.');
        }

        user.name = trimmedName;
        const saved = await this.userRepository.save(user);

        return {
            id: saved.id,
            email: saved.email,
            name: saved.name ?? null,
            role: this.resolveEffectiveRole(saved),
            mustChangePassword: Boolean(saved.mustChangePassword),
            profilePicture: saved.profilePicture ?? null,
        };
    }

    async updateProfilePicture(
        userId: string,
        dto: UpdateProfilePictureDto,
    ) {
        const user = await this.userRepository.findOne({
            where: { id: userId },
        });

        if (!user) {
            throw new NotFoundException('User not found.');
        }

        user.profilePicture = dto.profilePicture ?? null;
        const saved = await this.userRepository.save(user);

        return {
            id: saved.id,
            email: saved.email,
            name: saved.name ?? null,
            role: this.resolveEffectiveRole(saved),
            mustChangePassword: Boolean(saved.mustChangePassword),
            profilePicture: saved.profilePicture ?? null,
        };
    }

    async createUser(dto: CreateUserDto, currentUser: AuthenticatedUser) {
        this.assertSuperAdmin(currentUser);

        const email = dto.email.trim().toLowerCase();
        const existingUser = await this.userRepository.findOne({
            where: { email },
        });

        if (existingUser) {
            throw new ConflictException('Email already registered');
        }

        const role: UserRole =
            email === this.getSuperAdminEmail()
                ? 'super_admin'
                : (dto.role ?? 'employee');

        const passwordHash = await bcrypt.hash(dto.password, 12);
        const name = dto.name?.trim() || null;

        const user = this.userRepository.create({
            email,
            name,
            passwordHash,
            role,
            mustChangePassword: true,
        });

        const saved = await this.userRepository.save(user);

        return {
            id: saved.id,
            email: saved.email,
            name: saved.name ?? null,
            role: this.resolveEffectiveRole(saved),
            mustChangePassword: Boolean(saved.mustChangePassword),
            profilePicture: saved.profilePicture ?? null,
            createdAt: saved.createdAt,
        };
    }

    async removeUser(targetUserId: string, currentUser: AuthenticatedUser) {
        this.assertSuperAdmin(currentUser);

        if (targetUserId === currentUser.userId) {
            throw new BadRequestException('Cannot delete your own account.');
        }

        const user = await this.userRepository.findOne({
            where: { id: targetUserId },
        });

        if (!user) {
            throw new NotFoundException(`User "${targetUserId}" not found.`);
        }

        if (user.email.trim().toLowerCase() === this.getSuperAdminEmail()) {
            throw new BadRequestException(
                'Primary Super Admin cannot be deleted.',
            );
        }

        await this.userRepository.delete({ id: targetUserId });
        return { deleted: true, id: targetUserId };
    }

    async listUsers(currentUser: AuthenticatedUser) {
        this.assertSuperAdmin(currentUser);

        const users = await this.userRepository.find({
            order: { createdAt: 'ASC' },
        });

        return users.map((user) => ({
            id: user.id,
            email: user.email,
            name: user.name ?? null,
            role: this.resolveEffectiveRole(user),
            mustChangePassword: Boolean(user.mustChangePassword),
            profilePicture: user.profilePicture ?? null,
            createdAt: user.createdAt,
        }));
    }

    async updateUserRole(
        targetUserId: string,
        role: UserRole,
        currentUser: AuthenticatedUser,
    ) {
        this.assertSuperAdmin(currentUser);

        if (!VALID_USER_ROLES.includes(role)) {
            throw new BadRequestException(
                'role must be one of super_admin, admin, or employee.',
            );
        }

        const user = await this.userRepository.findOne({
            where: { id: targetUserId },
        });

        if (!user) {
            throw new NotFoundException(`User "${targetUserId}" not found.`);
        }

        if (
            user.email.trim().toLowerCase() === this.getSuperAdminEmail() &&
            role !== 'super_admin'
        ) {
            throw new BadRequestException(
                'Primary Super Admin role cannot be downgraded.',
            );
        }

        user.role = role;
        const saved = await this.userRepository.save(user);

        return {
            id: saved.id,
            email: saved.email,
            role: this.resolveEffectiveRole(saved),
        };
    }

    private getSuperAdminEmail(): string {
        return (process.env.SUPER_ADMIN_EMAIL || 'superadmin@ragapp.com')
            .trim()
            .toLowerCase();
    }

    private resolveRoleForNewUser(email: string): UserRole {
        return email === this.getSuperAdminEmail() ? 'super_admin' : 'employee';
    }

    private resolveEffectiveRole(user: Pick<User, 'email' | 'role'>): UserRole {
        if (user.email.trim().toLowerCase() === this.getSuperAdminEmail()) {
            return 'super_admin';
        }
        return user.role ?? 'employee';
    }

    private assertSuperAdmin(currentUser: AuthenticatedUser): void {
        const effectiveRole = this.resolveEffectiveRole({
            email: currentUser.email,
            role: currentUser.role,
        });
        if (effectiveRole !== 'super_admin') {
            throw new ForbiddenException(
                'Only Super Admin can manage users and roles.',
            );
        }
    }
}
