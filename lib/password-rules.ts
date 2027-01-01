/** Shared error message returned when a flagged one-time-password account calls a protected API. */
export const FIRST_PASSWORD_REQUIRED_ERROR = "Set your new password before continuing.";

/** True only when Supabase Auth flags the account for mandatory first-login password setup. */
export function mustChangePassword(user?: { app_metadata?: Record<string, unknown> | null } | null): boolean {
  return user?.app_metadata?.must_change_password === true;
}

/** Validates account passwords for sign-up and password updates. */
export function passwordProblem(password: string): string | null {
  if (!password || password.length < 8) {
    return "Use a password with at least 8 characters.";
  }
  if (/^\d+$/.test(password.trim())) {
    return "Password cannot contain only numbers. Include at least one letter or symbol.";
  }
  return null;
}
