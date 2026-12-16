
import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    ParseUUIDPipe,
    Patch,
    Post,
    UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { type UserRole } from '../entities';
import { AuthService } from './auth.service';
import { AllowWithPendingPasswordChange } from './decorators/allow-pending-password-change.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { UpdateProfileNameDto } from './dto/update-profile-name.dto';
import { UpdateProfilePictureDto } from './dto/update-profile-picture.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { type AuthenticatedUser } from './strategies/jwt.strategy';

@Controller('auth')
export class AuthController {
    constructor(private readonly authService: AuthService) { }

    @Post('register')
    @HttpCode(HttpStatus.CREATED)
    @Throttle({
        default: {
            limit: 10,
            ttl: 60000,
        },
    })
    register(@Body() dto: RegisterDto) {
        return this.authService.register(dto);
    }

    @Post('login')
    @HttpCode(HttpStatus.OK)
    @Throttle({
        default: {
            limit: 5,
            ttl: 60000,
        },
    })
    login(@Body() dto: LoginDto) {
        return this.authService.login(dto);
    }

    @Post('change-password')
    @UseGuards(JwtAuthGuard)
    @AllowWithPendingPasswordChange()
    @HttpCode(HttpStatus.OK)
    changePassword(
        @CurrentUser() user: AuthenticatedUser,
        @Body() dto: ChangePasswordDto,
    ) {
        return this.authService.changePassword(user.userId, dto);
    }

    @Post('logout')
    @UseGuards(JwtAuthGuard)
    @AllowWithPendingPasswordChange()
    @HttpCode(HttpStatus.OK)
    logout() {
        return { message: 'Logged out successfully' };
    }

    @Get('me')
    @UseGuards(JwtAuthGuard)
    getProfile(@CurrentUser() user: AuthenticatedUser) {
        return {
            id: user.userId,
            email: user.email,
            name: user.name,
            role: user.role,
            mustChangePassword: user.mustChangePassword,
            profilePicture: user.profilePicture,
        };
    }

    @Patch('profile-name')
    @UseGuards(JwtAuthGuard)
    updateProfileName(
        @CurrentUser() user: AuthenticatedUser,
        @Body() dto: UpdateProfileNameDto,
    ) {
        return this.authService.updateProfileName(user.userId, dto);
    }

    @Patch('profile-picture')
    @UseGuards(JwtAuthGuard)
    updateProfilePicture(
        @CurrentUser() user: AuthenticatedUser,
        @Body() dto: UpdateProfilePictureDto,
    ) {
        return this.authService.updateProfilePicture(user.userId, dto);
    }

    @Get('users')
    @UseGuards(JwtAuthGuard)
    listUsers(@CurrentUser() user: AuthenticatedUser) {
        return this.authService.listUsers(user);
    }

    @Post('users')
    @UseGuards(JwtAuthGuard)
    @HttpCode(HttpStatus.CREATED)
    createUser(
        @Body() dto: CreateUserDto,
        @CurrentUser() user: AuthenticatedUser,
    ) {
        return this.authService.createUser(dto, user);
    }

    @Patch('users/:id/role')
    @UseGuards(JwtAuthGuard)
    updateUserRole(
        @Param('id', ParseUUIDPipe) id: string,
        @Body('role') role: UserRole,
        @CurrentUser() user: AuthenticatedUser,
    ) {
        return this.authService.updateUserRole(id, role, user);
    }

    @Delete('users/:id')
    @UseGuards(JwtAuthGuard)
    removeUser(
        @Param('id', ParseUUIDPipe) id: string,
        @CurrentUser() user: AuthenticatedUser,
    ) {
        return this.authService.removeUser(id, user);
    }
}
