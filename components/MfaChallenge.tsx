import React, { useState, useRef, useEffect, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import { recoverWithCode } from '../services/securityApi';
import Logo from './Logo';

interface MfaChallengeProps {
  userEmail?: string;
  onVerified: () => Promise<void> | void;
  onRecovered: (remainingCodes: number) => Promise<void> | void;
}

const MfaChallenge: React.FC<MfaChallengeProps> = ({ userEmail, onVerified, onRecovered }) => {
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const totpInputRef = useRef<HTMLInputElement>(null);
  const recoveryInputRef = useRef<HTMLInputElement>(null);
  const verifyingRef = useRef(false);

  useEffect(() => {
    if (mode === 'totp') {
      totpInputRef.current?.focus();
    } else {
      recoveryInputRef.current?.focus();
    }
  }, [mode]);

  const submitTotpCode = useCallback(async (digits: string) => {
    if (verifyingRef.current || digits.length !== 6) return;
    verifyingRef.current = true;
    setLoading(true);
    setError(null);

    try {
      const { data: factorsData, error: factorsError } = await supabase.auth.mfa.listFactors();
      if (factorsError) {
        throw new Error(factorsError.message);
      }

      const totpFactor = factorsData?.totp?.find(f => f.status === 'verified') || factorsData?.totp?.[0];
      if (!totpFactor) {
        throw new Error('No authenticator factor found on this account. Try signing out and back in.');
      }

      const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
        factorId: totpFactor.id,
        code: digits,
      });

      if (verifyError) {
        throw new Error('That code did not match. Wait for a fresh 6-digit code and try again.');
      }

      await onVerified();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification failed. Please try again.';
      setError(msg);
      setCode('');
      setTimeout(() => totpInputRef.current?.focus(), 0);
    } finally {
      verifyingRef.current = false;
      setLoading(false);
    }
  }, [onVerified]);

  const handleTotpChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 6);
    setCode(digits);
    if (error) setError(null);
    if (digits.length === 6) {
      void submitTotpCode(digits);
    }
  };

  const handleTotpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitTotpCode(code);
  };

  const handleRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = recoveryCode.trim();
    if (!cleaned || loading) return;

    setLoading(true);
    setError(null);
    try {
      const result = await recoverWithCode(cleaned);
      const { error: refreshError } = await supabase.auth.refreshSession();
      if (refreshError) {
        throw new Error('Recovery succeeded, but refreshing your session failed. Please sign in again.');
      }
      await onRecovered(result.remaining_codes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Recovery code was rejected.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    setLoading(true);
    await supabase.auth.signOut();
    setLoading(false);
  };

  return (
    <div
      className="relative flex flex-col items-center justify-center min-h-[100dvh] px-4 bg-paper dark:bg-paper-dark nota-ambient-bg overflow-hidden animate-fade-in"
      style={{
        paddingTop: 'max(2rem, env(safe-area-inset-top))',
        paddingBottom: 'max(2rem, env(safe-area-inset-bottom))',
      }}
    >
      <div
        className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-accent/10 blur-3xl animate-float-gentle"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-28 -right-24 w-80 h-80 rounded-full bg-emerald-400/10 blur-3xl animate-float-gentle"
        style={{ animationDelay: '-3.5s' }}
        aria-hidden="true"
      />

      <div className="relative w-full max-w-sm p-7 sm:p-8 space-y-6 bg-white/92 dark:bg-charcoal-dark/92 backdrop-blur-md rounded-2xl shadow-card border border-chrome/60 dark:border-border-dark/60 animate-pop-in">
        <div className="flex flex-col items-center text-center space-y-2">
          <Logo />
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-xs font-semibold mt-1">
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
            </svg>
            <span>Two-Factor Verification</span>
          </div>
          <h1 className="text-2xl font-bold text-charcoal dark:text-text-dark font-sans tracking-tight pt-0.5">
            {mode === 'totp' ? 'Enter your 6-digit code' : 'Use a recovery code'}
          </h1>
          <p className="text-sm text-charcoal/65 dark:text-text-dark/65 leading-relaxed">
            {mode === 'totp'
              ? 'Open your authenticator app and enter the current code to unlock your notes.'
              : 'Enter one of your single-use recovery codes. This unlocks your account and resets your old authenticator.'}
          </p>
          {userEmail && (
            <p className="text-xs font-medium text-charcoal/50 dark:text-text-dark/50 truncate max-w-full">
              {userEmail}
            </p>
          )}
        </div>

        {mode === 'totp' ? (
          <form className="space-y-4" onSubmit={handleTotpSubmit}>
            <div className="space-y-1.5">
              <label
                htmlFor="mfa-totp-code"
                className="block text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55 px-0.5 text-center"
              >
                Authenticator Code
              </label>
              <input
                ref={totpInputRef}
                id="mfa-totp-code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                enterKeyHint="done"
                maxLength={6}
                value={code}
                onChange={(e) => handleTotpChange(e.target.value)}
                placeholder="000000"
                disabled={loading}
                className="w-full min-h-[56px] px-4 py-3 text-center text-2xl font-mono font-bold tracking-[0.4em] text-charcoal dark:text-text-dark bg-paper/90 dark:bg-paper-dark/90 border border-chrome dark:border-border-dark rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/45 focus:border-accent transition-all placeholder:text-charcoal/20 dark:placeholder:text-text-dark/20"
                required
              />
            </div>

            <button
              type="submit"
              disabled={loading || code.length !== 6}
              className="w-full min-h-[48px] py-2.5 px-4 font-semibold text-base sm:text-sm text-white bg-accent rounded-xl shadow-md hover:bg-accent/90 active:scale-[0.98] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-accent disabled:opacity-45 disabled:shadow-none transition-all"
            >
              {loading ? 'Verifying…' : 'Verify & Unlock Notes'}
            </button>
          </form>
        ) : (
          <form className="space-y-4" onSubmit={handleRecoverySubmit}>
            <div className="space-y-1.5">
              <label
                htmlFor="mfa-recovery-code"
                className="block text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55 px-0.5"
              >
                Recovery Code
              </label>
              <input
                ref={recoveryInputRef}
                id="mfa-recovery-code"
                type="text"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="done"
                value={recoveryCode}
                onChange={(e) => {
                  setRecoveryCode(e.target.value.toUpperCase());
                  if (error) setError(null);
                }}
                placeholder="ABCD-EFGH-JKLM"
                disabled={loading}
                className="w-full min-h-[52px] px-4 py-3 text-center text-lg font-mono font-semibold tracking-wider text-charcoal dark:text-text-dark bg-paper/90 dark:bg-paper-dark/90 border border-chrome dark:border-border-dark rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/45 focus:border-accent transition-all placeholder:text-charcoal/25 dark:placeholder:text-text-dark/25"
                required
              />
            </div>

            <button
              type="submit"
              disabled={loading || recoveryCode.trim().length < 8}
              className="w-full min-h-[48px] py-2.5 px-4 font-semibold text-base sm:text-sm text-white bg-accent rounded-xl shadow-md hover:bg-accent/90 active:scale-[0.98] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-accent disabled:opacity-45 disabled:shadow-none transition-all"
            >
              {loading ? 'Checking recovery code…' : 'Unlock with Recovery Code'}
            </button>
          </form>
        )}

        {error && (
          <div role="alert" className="px-3.5 py-2.5 rounded-xl bg-coral/10 border border-coral/25 text-center text-xs font-medium text-coral">
            {error}
          </div>
        )}

        <div className="pt-2 border-t border-chrome/50 dark:border-border-dark/50 flex flex-col gap-1">
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setMode(m => (m === 'totp' ? 'recovery' : 'totp'));
              setError(null);
            }}
            className="w-full min-h-[44px] text-sm font-medium text-accent hover:bg-accent/8 rounded-xl transition-colors disabled:opacity-50"
          >
            {mode === 'totp' ? 'Lost your authenticator? Use a recovery code' : 'Back to 6-digit authenticator code'}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={handleSignOut}
            className="w-full min-h-[44px] text-sm font-medium text-charcoal/55 dark:text-text-dark/55 hover:text-charcoal dark:hover:text-text-dark hover:bg-black/5 dark:hover:bg-white/5 rounded-xl transition-colors disabled:opacity-50"
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
};

export default MfaChallenge;
