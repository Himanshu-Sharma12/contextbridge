import { Module } from '@nestjs/common';
import { AUTH_PROVIDER } from './auth-provider.interface';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { DevLocalAuthAdapter } from './dev-local-auth.adapter';

@Module({
  controllers: [AuthController],
  providers: [
    DevLocalAuthAdapter,
    {
      provide: AUTH_PROVIDER,
      useExisting: DevLocalAuthAdapter,
    },
    AuthService,
  ],
  exports: [AUTH_PROVIDER, AuthService],
})
export class AuthModule {}
