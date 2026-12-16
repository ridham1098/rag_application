
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { User } from '../entities';

describe('AuthService', () => {
  let service: AuthService;

  const mockRepository = {
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    createQueryBuilder: jest.fn(),
  };

  const mockJwtService = {
    signAsync: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: getRepositoryToken(User),
          useValue: mockRepository,
        },
        {
          provide: JwtService,
          useValue: mockJwtService,
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('sets mustChangePassword to true when Super Admin creates a user', async () => {
    mockRepository.findOne.mockResolvedValueOnce(null);
    mockRepository.create.mockImplementation((input: Partial<User>) => input);
    mockRepository.save.mockImplementation(async (input: Partial<User>) => ({
      id: 'user-1',
      createdAt: new Date(),
      ...input,
    }));

    const created = await service.createUser(
      {
        email: 'newemp@ragapp.com',
        password: 'TempPassword123!',
        role: 'employee',
      },
      {
        userId: 'super-1',
        email: 'superadmin@ragapp.com',
        name: null,
        role: 'super_admin',
        mustChangePassword: false,
        profilePicture: null,
      },
    );

    expect(created.mustChangePassword).toBe(true);
    expect(created.role).toBe('employee');
  });

  it('changePassword rejects wrong current password, rejects reusing temp password, and clears mustChangePassword', async () => {
    const tempHash = await bcrypt.hash('TempPassword123!', 4);
    const storedUser = {
      id: 'user-1',
      email: 'newemp@ragapp.com',
      role: 'employee' as const,
      passwordHash: tempHash,
      mustChangePassword: true,
    };

    const qb = {
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(storedUser),
    };
    mockRepository.createQueryBuilder.mockReturnValue(qb);
    mockRepository.save.mockImplementation(async (u: User) => u);

    await expect(
      service.changePassword('user-1', {
        currentPassword: 'WrongPassword!',
        newPassword: 'NewStrongPassword123!',
      }),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      service.changePassword('user-1', {
        currentPassword: 'TempPassword123!',
        newPassword: 'TempPassword123!',
      }),
    ).rejects.toThrow(BadRequestException);

    const updated = await service.changePassword('user-1', {
      currentPassword: 'TempPassword123!',
      newPassword: 'NewStrongPassword123!',
    });

    expect(updated.user.mustChangePassword).toBe(false);
    expect(storedUser.mustChangePassword).toBe(false);
    expect(await bcrypt.compare('NewStrongPassword123!', storedUser.passwordHash)).toBe(true);
  });

  it('updateProfilePicture saves and clears profilePicture for the authenticated user', async () => {
    const storedUser = {
      id: 'user-1',
      email: 'harshita@app.com',
      role: 'employee' as const,
      mustChangePassword: false,
      profilePicture: null as string | null,
    };

    mockRepository.findOne.mockResolvedValue(storedUser);
    mockRepository.save.mockImplementation(async (u: User) => u);

    const sampleDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const saved = await service.updateProfilePicture('user-1', {
      profilePicture: sampleDataUrl,
    });
    expect(saved.profilePicture).toBe(sampleDataUrl);

    const cleared = await service.updateProfilePicture('user-1', {
      profilePicture: null,
    });
    expect(cleared.profilePicture).toBeNull();
  });

  it('updateProfileName trims and saves the user display name', async () => {
    const storedUser = {
      id: 'user-1',
      email: 'sfs.ridham@app.com',
      name: null as string | null,
      role: 'employee' as const,
      mustChangePassword: false,
      profilePicture: null as string | null,
    };

    mockRepository.findOne.mockResolvedValue(storedUser);
    mockRepository.save.mockImplementation(async (u: User) => u);

    const updated = await service.updateProfileName('user-1', {
      name: '  Ridham Koundal  ',
    });
    expect(updated.name).toBe('Ridham Koundal');
  });
});
