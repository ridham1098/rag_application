
import {
    Body,
    Controller,
    Delete,
    ForbiddenException,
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

import { AuthService } from './auth.service';
import { AllowWithPendingPasswordChange } from './decorators/allow-pending-password-change.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { Roles } from './decorators/roles.decorator';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateProfileNameDto } from './dto/update-profile-name.dto';
import { UpdateProfilePictureDto } from './dto/update-profile-picture.dto';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { type AuthenticatedUser } from './strategies/jwt.strategy';

@Controller('auth')
export class AuthController {
    constructor(private readonly authService: AuthService) { }

    @Post('register')
    @HttpCode(HttpStatus.FORBIDDEN)
    register() {
        throw new ForbiddenException(
            'Public registration is disabled. Contact your Super Admin.',
        );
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
    logout(@CurrentUser() user: AuthenticatedUser) {
        return this.authService.logout(user.userId);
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
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('super_admin')
    listUsers(@CurrentUser() user: AuthenticatedUser) {
        return this.authService.listUsers(user);
    }

    @Post('users')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('super_admin')
    @HttpCode(HttpStatus.CREATED)
    createUser(
        @Body() dto: CreateUserDto,
        @CurrentUser() user: AuthenticatedUser,
    ) {
        return this.authService.createUser(dto, user);
    }

    @Patch('users/:id/role')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('super_admin')
    updateUserRole(
        @Param('id', ParseUUIDPipe) id: string,
        @Body() dto: UpdateUserRoleDto,
        @CurrentUser() user: AuthenticatedUser,
    ) {
        return this.authService.updateUserRole(id, dto.role, user);
    }

    @Delete('users/:id')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('super_admin')
    removeUser(
        @Param('id', ParseUUIDPipe) id: string,
        @CurrentUser() user: AuthenticatedUser,
    ) {
        return this.authService.removeUser(id, user);
    }
}
