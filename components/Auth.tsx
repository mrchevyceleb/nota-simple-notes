import React, { useEffect, useState } from 'react';
import { supabase } from '../supabaseClient';
import Logo from './Logo';

const envPasswordReset = import.meta.env.VITE_PASSWORD_RESET_ENABLED;
const envSignupsEnabled = import.meta.env.VITE_SIGNUP_ENABLED;
const supabaseUrl = import.meta.env.VITE_SB_URL;
const supabaseAnonKey = import.meta.env.VITE_SB_ANON_KEY;

const Auth: React.FC = () => {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [loading, setLoading] = useState<'submit' | 'forgot' | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [signupsEnabled, setSignupsEnabled] = useState<boolean>(
    envSignupsEnabled === 'true'
  );
  const [passwordResetEnabled, setPasswordResetEnabled] = useState<boolean>(
    envPasswordReset === 'true'
  );

  useEffect(() => {
    if (!supabaseUrl || !supabaseAnonKey) return;
    const controller = new AbortController();
    fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/settings`, {
      headers: { apikey: supabaseAnonKey },
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((settings: { mailer_autoconfirm?: boolean; disable_signup?: boolean } | null) => {
        if (!settings) return;
        if (envSignupsEnabled !== 'true' && envSignupsEnabled !== 'false') {
          const open = settings.disable_signup === false;
          setSignupsEnabled(open);
          if (!open) setMode('signin');
        }
        if (envPasswordReset !== 'true' && envPasswordReset !== 'false' && settings.mailer_autoconfirm === false) {
          setPasswordResetEnabled(true);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const switchMode = (nextMode: 'signin' | 'signup') => {
    if (loading) return;
    if (nextMode === 'signup' && !signupsEnabled) return;
    setMode(nextMode);
    setError(null);
    setMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || password.length < 6) return;
    setError(null);
    setMessage(null);
    setLoading('submit');

    if (mode === 'signin' || !signupsEnabled) {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        setError(signInError.message);
      }
    } else {
      const { data, error: signUpError } = await supabase.auth.signUp({
        email: email.trim(),
        password,
      });
      if (signUpError) {
        setError(signUpError.message);
      } else if (!data.session) {
        setMessage('Check your email for the confirmation link!');
      }
    }
    setLoading(null);
  };

  const handleForgotPassword = async () => {
    if (!email.trim()) {
      setError('Enter your email address first so we know where to send the reset link.');
      return;
    }
    setError(null);
    setMessage(null);
    setLoading('forgot');

    const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: window.location.origin,
    });

    if (resetError) {
      const lower = resetError.message.toLowerCase();
      if (lower.includes('sending') || lower.includes('smtp') || lower.includes('recovery email')) {
        setError("Password reset email isn't configured on this server yet.");
      } else {
        setError(resetError.message);
      }
    } else {
      setMessage('Check your email for password reset instructions.');
    }
    setLoading(null);
  };

  const passwordTooShort = password.length > 0 && password.length < 6;
  const canSubmit = !loading && email.trim().length > 0 && password.length >= 6;

  return (
    <div
      className="relative flex flex-col items-center justify-center min-h-[100dvh] px-4 nota-ambient-bg overflow-hidden animate-fade-in"
      style={{
        paddingTop: 'max(2rem, env(safe-area-inset-top))',
        paddingBottom: 'max(2rem, env(safe-area-inset-bottom))',
      }}
    >
      {/* Subtle tilted back-sheet behind the login card for tactile depth */}
      <div
        className="pointer-events-none absolute w-full max-w-sm h-[420px] rounded-3xl bg-[#FBF1C7]/75 dark:bg-[#2B2419]/65 border border-[#D98A16]/25 -rotate-3 translate-y-2 shadow-lg hidden sm:block"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-accent/14 blur-3xl animate-float-gentle"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-28 -right-24 w-80 h-80 rounded-full bg-[#D98A16]/14 blur-3xl animate-float-gentle"
        style={{ animationDelay: '-3.5s' }}
        aria-hidden="true"
      />

      <div className="relative w-full max-w-sm p-7 sm:p-8 space-y-6 nota-sheet-surface rounded-3xl animate-pop-in">
        <div className="flex flex-col items-center text-center">
          <div className="mb-5">
            <Logo size="lg" />
          </div>
          <h1 className="font-display text-2xl sm:text-[27px] font-bold text-charcoal dark:text-text-dark tracking-tight">
            {mode === 'signin' ? 'Welcome back' : 'Start your notebook'}
          </h1>
          <p className="mt-2 text-sm text-charcoal/65 dark:text-text-dark/65 leading-relaxed max-w-[18.5rem]">
            Notes, sketches, and ideas — synced live across your phone and laptop.
          </p>
        </div>

        {signupsEnabled && (
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="grid grid-cols-2 p-1 rounded-2xl nota-well"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signin'}
              disabled={loading !== null}
              onClick={() => switchMode('signin')}
              className={`min-h-[44px] py-2 text-sm font-semibold rounded-xl transition-all disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer ${
                mode === 'signin'
                  ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-sm'
                  : 'text-charcoal/60 dark:text-text-dark/60 hover:text-charcoal dark:hover:text-text-dark'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              disabled={loading !== null}
              onClick={() => switchMode('signup')}
              className={`min-h-[44px] py-2 text-sm font-semibold rounded-xl transition-all disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer ${
                mode === 'signup'
                  ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-sm'
                  : 'text-charcoal/60 dark:text-text-dark/60 hover:text-charcoal dark:hover:text-text-dark'
              }`}
            >
              Sign Up
            </button>
          </div>
        )}

        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-1.5">
            <label htmlFor="email" className="block text-[11px] font-bold uppercase tracking-[0.12em] text-charcoal/60 dark:text-text-dark/60 px-0.5">
              Email
            </label>
            <input
              id="email"
              className="w-full min-h-[48px] px-3.5 py-2.5 text-base sm:text-sm text-charcoal dark:text-text-dark nota-well rounded-xl focus:outline-none transition-all placeholder:text-charcoal/40 dark:placeholder:text-text-dark/35"
              type="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <label htmlFor="password" className="block text-[11px] font-bold uppercase tracking-[0.12em] text-charcoal/60 dark:text-text-dark/60">
                Password
              </label>
              {passwordResetEnabled && mode === 'signin' && (
                <button
                  type="button"
                  onClick={handleForgotPassword}
                  className="text-xs font-semibold text-accent dark:text-accent-dark hover:underline focus:outline-none focus:ring-1 focus:ring-accent rounded disabled:opacity-50"
                  disabled={!!loading || !email.trim()}
                >
                  {loading === 'forgot' ? 'Sending…' : 'Forgot password?'}
                </button>
              )}
            </div>
            <div className="relative">
              <input
                id="password"
                className="w-full min-h-[48px] px-3.5 py-2.5 pr-12 text-base sm:text-sm text-charcoal dark:text-text-dark nota-well rounded-xl focus:outline-none transition-all placeholder:text-charcoal/40 dark:placeholder:text-text-dark/35"
                type={showPassword ? 'text' : 'password'}
                enterKeyHint="done"
                placeholder={mode === 'signup' ? 'Create a password (6+ characters)' : 'Your password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword(v => !v)}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-charcoal/50 dark:text-text-dark/50 hover:text-charcoal dark:hover:text-text-dark hover:bg-charcoal/6 dark:hover:bg-white/6 transition-colors cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? (
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                  </svg>
                ) : (
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                )}
              </button>
            </div>
            {passwordTooShort && (
              <p className="text-xs text-[#9A6008] dark:text-[#F5C065] px-0.5 font-medium">
                Use at least 6 characters ({6 - password.length} more to go).
              </p>
            )}
          </div>

          <button
            type="submit"
            className="w-full min-h-[48px] py-2.5 px-4 font-semibold text-base sm:text-sm nota-keycap-primary rounded-xl focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-accent cursor-pointer"
            disabled={!canSubmit}
          >
            {loading === 'submit'
              ? (mode === 'signin' ? 'Signing in…' : 'Creating account…')
              : (mode === 'signin' ? 'Sign In' : 'Create Account')}
          </button>
        </form>

        {error && (
          <div role="alert" className="px-3.5 py-2.5 rounded-xl bg-coral/10 border border-coral/30 text-center text-xs font-semibold text-[#B91C1C] dark:text-[#FCA5A5]">
            {error}
          </div>
        )}
        {message && (
          <div role="status" className="px-3.5 py-2.5 rounded-xl bg-[#1F8A5B]/12 border border-[#1F8A5B]/30 text-center text-xs font-semibold text-[#146542] dark:text-[#5EE2A8]">
            {message}
          </div>
        )}
      </div>
    </div>
  );
};

export default Auth;
