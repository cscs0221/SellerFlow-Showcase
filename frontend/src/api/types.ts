export type Portal = 'buyer' | 'employee';

export type EmployeeRole = 'operations' | 'store_admin';

export type StoreAuthorizationStatus = 'active' | 'revoked';

export interface ApiEnvelope<T> {
  code: string;
  message: string;
  data: T;
}

export interface BuyerProfile {
  id: string;
  username: string;
  display_name?: string;
  email?: string;
  role: 'buyer';
  status: 'active' | 'disabled';
}

export interface EmployeeStore {
  id: string;
  name: string;
  code: string;
  site?: string;
  currency?: string;
  timezone?: string;
  authorization_status: StoreAuthorizationStatus;
  authorized_at?: string;
  revoked_at?: string;
}

export interface EmployeeProfile {
  id: string;
  username: string;
  display_name?: string;
  email?: string;
  role: EmployeeRole;
  status: 'active' | 'disabled';
  stores: EmployeeStore[];
  current_store_id: string | null;
  must_change_password?: boolean;
}

export interface LoginResult<TProfile> {
  access_token: string;
  token_type?: string;
  expires_in: number;
  profile: TProfile;
}

export interface LoginRequest {
  account: string;
  password: string;
}

export interface RegisterRequest {
  username: string;
  email: string;
  password: string;
  confirm_password: string;
}

export interface RegisterResult {
  buyer_id: string;
  status: 'active';
}

export interface ChangePasswordRequest {
  old_password: string;
  new_password: string;
}

export interface SelectStoreRequest {
  store_id: string;
}
