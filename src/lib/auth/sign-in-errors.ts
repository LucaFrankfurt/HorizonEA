import { ApiError } from "../api/errors";

/** Shown on the sign-in page. The page receives only the key, so a link cannot put words into it. */
export const SIGN_IN_ERRORS = {
  failed: "Signing in failed. Try again. If it keeps happening, the server log names the reason.",
  cancelled: "Signing in was cancelled.",
  expired: "Signing in took too long or was started again in another tab. Try again.",
  unavailable: "The identity provider does not answer. Try again in a few minutes.",
  email_missing: "Your identity provider did not share your e-mail address, which HorizonEA needs for a new account. Ask an admin.",
  email_taken: "An account with your e-mail address exists already, but it cannot be linked to this sign-in. Ask an admin; the README names the reasons under “Users and sign-in”.",
  not_invited: "This account has no access to HorizonEA. Choose another one, or ask an admin to add your e-mail address under Settings → Users.",
  inactive: "Your account is deactivated. Ask an admin.",
} as const;

export type SignInErrorCode = keyof typeof SIGN_IN_ERRORS;

export class SignInError extends ApiError {
  constructor(public code: SignInErrorCode) {
    super(403, SIGN_IN_ERRORS[code]);
  }
}
