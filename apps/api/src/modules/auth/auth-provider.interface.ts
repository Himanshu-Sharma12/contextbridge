import type { AuthSession, AuthUser, LoginPayload, RegisterPayload } from '@contextbridge/shared-types';

export const AUTH_PROVIDER = Symbol('AUTH_PROVIDER');

export interface LogoutResult {
  loggedOut: true;
  mode: 'stateless_client_discard';
  message: string;
}

export interface AuthProviderAdapter {
  register(input: RegisterPayload): Promise<AuthSession>;
  login(input: LoginPayload): Promise<AuthSession>;
  verifyAccessToken(token: string): Promise<AuthUser>;
  logout(userId: string): Promise<LogoutResult>;
}
