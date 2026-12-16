import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class UpdateProfilePictureDto {
  @IsOptional()
  @IsString()
  @MaxLength(300_000)
  @Matches(/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/, {
    message:
      'profilePicture must be a base64-encoded JPEG, PNG, or WebP image data URL.',
  })
  profilePicture: string | null;
}
