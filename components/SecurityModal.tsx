import React, { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../supabaseClient';
import PasswordForm from './PasswordForm';
import {
  ApiKeyRecord,
  createApiKey,
  generateRecoveryCodes,
  getRecoveryCodesStatus,
  listApiKeys,
  revokeApiKey,
} from '../services/securityApi';

interface SecurityModalProps {
  isOpen: boolean;
  onClose: () => void;
  userEmail?: string;
  onMfaChanged: (enabled: boolean) => void;
  onToast?: (message: string, type?: 'error' | 'success' | 'info') => void;
}

interface EnrollmentData {
  factorId: string;
  qrCodeSrc: string;
  secret: string;
  uri: string;
}

interface VerifiedFactorSummary {
  id: string;
  label: string;
}

const FOCUSABLE_SELECTOR = [
  'summary',
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function formatSecretGroups(secret: string): string {
  return secret.replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim();
}

function toQrImageSrc(rawQr: string): string {
  const trimmed = rawQr.trim();
  if (trimmed.startsWith('data:')) return trimmed;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
}

function formatRelativeDate(iso: string | null): string {
  if (!iso) return 'Never used';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString();
}

const SecurityModal: React.FC<SecurityModalProps> = ({
  isOpen,
  onClose,
  userEmail,
  onMfaChanged,
  onToast,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [activeTab, setActiveTab] = useState<'2fa' | 'keys'>('2fa');

  // 2FA state
  const [mfaLoading, setMfaLoading] = useState(true);
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [verifiedFactors, setVerifiedFactors] = useState<VerifiedFactorSummary[]>([]);
  const [recoveryRemaining, setRecoveryRemaining] = useState<number>(0);
  const [recoveryTotal, setRecoveryTotal] = useState<number>(0);

  // Enrollment state
  const [enrollment, setEnrollment] = useState<EnrollmentData | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // One-time recovery codes reveal / retry gate (cannot be accidentally dismissed!)
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [generatingRecoveryCodes, setGeneratingRecoveryCodes] = useState(false);
  const [pendingRecoveryRetry, setPendingRecoveryRetry] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [downloadedCodes, setDownloadedCodes] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);

  // Disable 2FA confirmation state
  const [disableFactorId, setDisableFactorId] = useState<string | null>(null);
  const [disableCode, setDisableCode] = useState('');

  // API keys state
  const [keysLoading, setKeysLoading] = useState(false);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<{ name: string; secret: string } | null>(null);
  const [copiedApiKey, setCopiedApiKey] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const hasVerifiedMfa = verifiedFactors.length > 0;
  // Block closing modal while recovery codes are actively generating or shown for one-time saving.
  // On retry failure, the retry screen provides an explicit exit button so the user is never trapped.
  const dismissLocked = Boolean(freshRecoveryCodes || generatingRecoveryCodes || pendingRecoveryRetry);

  const loadMfaState = useCallback(async () => {
    setMfaLoading(true);
    setMfaError(null);
    try {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) throw new Error(error.message);

      const verified = (data?.totp || [])
        .filter(f => f.status === 'verified')
        .map((f, idx) => ({
          id: f.id,
          label: f.friendly_name?.trim() || `Authenticator ${idx + 1}`,
        }));

      setVerifiedFactors(verified);
      onMfaChanged(verified.length > 0);

      if (verified.length > 0) {
        try {
          const status = await getRecoveryCodesStatus();
          setRecoveryRemaining(status.remaining_count);
          setRecoveryTotal(status.total_count);
        } catch {
          // Non-fatal if status check temporarily fails; factor state is still authoritative.
        }
      } else {
        setRecoveryRemaining(0);
        setRecoveryTotal(0);
      }
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'Could not load security status.');
    } finally {
      setMfaLoading(false);
    }
  }, [onMfaChanged]);

  const loadApiKeys = useCallback(async () => {
    setKeysLoading(true);
    setKeysError(null);
    try {
      const rows = await listApiKeys();
      setApiKeys(rows);
    } catch (err) {
      setKeysError(err instanceof Error ? err.message : 'Could not load agent API keys.');
    } finally {
      setKeysLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEnrollment(null);
    setVerifyCode('');
    setFreshRecoveryCodes(null);
    setGeneratingRecoveryCodes(false);
    setPendingRecoveryRetry(false);
    setCopiedCodes(false);
    setDownloadedCodes(false);
    setConfirmRegen(false);
    setDisableFactorId(null);
    setDisableCode('');
    setCreatedSecret(null);
    setConfirmRevokeId(null);
    void loadMfaState();
    void loadApiKeys();

    requestAnimationFrame(() => {
      const firstFocusable = dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (firstFocusable || dialogRef.current)?.focus();
    });

    return () => {
      const isVisibleTarget = (el: HTMLElement | null): el is HTMLElement => {
        if (!el || !document.contains(el)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < window.innerWidth;
      };
      if (isVisibleTarget(previousFocusRef.current)) {
        previousFocusRef.current.focus();
        return;
      }
      const candidates = [
        document.querySelector<HTMLElement>('button[data-security-trigger="true"]'),
        document.querySelector<HTMLElement>('button[aria-label="Open menu"]'),
      ];
      for (const candidate of candidates) {
        if (isVisibleTarget(candidate)) {
          candidate.focus();
          return;
        }
      }
    };
  }, [isOpen, loadMfaState, loadApiKeys]);

  // Keyboard focus trap + guarded Escape handling
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!dismissLocked) {
          e.preventDefault();
          onClose();
        }
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;

      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter(el => el.offsetParent !== null);

      if (focusables.length === 0) {
        e.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey) {
        if (!active || active === first || !dialogRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !dialogRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose, dismissLocked]);

  const handleStartEnrollment = async () => {
    setMfaBusy(true);
    setMfaError(null);
    setCopiedSecret(false);

    try {
      const { data: existing } = await supabase.auth.mfa.listFactors();
      const allFactors = existing?.all || [];
      for (const f of allFactors) {
        if (f.status === 'unverified') {
          await supabase.auth.mfa.unenroll({ factorId: f.id }).catch(() => {});
        }
      }

      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        issuer: 'Nota',
        friendlyName: 'Authenticator App',
      });

      if (error || !data?.totp) {
        throw new Error(error?.message || 'Could not start authenticator setup.');
      }

      setEnrollment({
        factorId: data.id,
        qrCodeSrc: toQrImageSrc(data.totp.qr_code),
        secret: data.totp.secret,
        uri: data.totp.uri,
      });
      setVerifyCode('');
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'Could not start 2FA setup.');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleCancelEnrollment = async () => {
    if (mfaBusy) return;
    const pendingId = enrollment?.factorId;
    setEnrollment(null);
    setVerifyCode('');
    setMfaError(null);
    if (pendingId) {
      await supabase.auth.mfa.unenroll({ factorId: pendingId }).catch(() => {});
    }
  };

  const mintRecoveryBatch = async () => {
    setGeneratingRecoveryCodes(true);
    try {
      const codes = await generateRecoveryCodes();
      setFreshRecoveryCodes(codes.recovery_codes);
      setPendingRecoveryRetry(false);
      setRecoveryRemaining(codes.remaining_count);
      setRecoveryTotal(codes.total_count);
      setCopiedCodes(false);
      setDownloadedCodes(false);
    } finally {
      setGeneratingRecoveryCodes(false);
    }
  };

  const handleVerifyEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollment || verifyCode.length !== 6 || mfaBusy) return;

    setMfaBusy(true);
    setGeneratingRecoveryCodes(true);
    setMfaError(null);
    try {
      const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
        factorId: enrollment.factorId,
        code: verifyCode,
      });
      if (verifyError) {
        setGeneratingRecoveryCodes(false);
        throw new Error('That 6-digit code did not match. Wait for the next code and try again.');
      }

      const { data: refreshed } = await supabase.auth.refreshSession();
      if (refreshed.session?.access_token) {
        supabase.realtime.setAuth(refreshed.session.access_token);
      }

      setEnrollment(null);
      setVerifyCode('');
      await loadMfaState();

      // Immediately mint 8 single-use recovery codes while dismiss remains locked!
      try {
        await mintRecoveryBatch();
      } catch (rcErr) {
        setPendingRecoveryRetry(true);
        setMfaError(rcErr instanceof Error ? rcErr.message : 'Could not generate recovery codes.');
      } finally {
        setGeneratingRecoveryCodes(false);
      }
    } catch (err) {
      setGeneratingRecoveryCodes(false);
      setMfaError(err instanceof Error ? err.message : 'Verification failed.');
      setVerifyCode('');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleRetryRecoveryGeneration = async () => {
    setMfaBusy(true);
    setMfaError(null);
    try {
      await mintRecoveryBatch();
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'Could not generate recovery codes.');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleRegenerateRecoveryCodes = async () => {
    setMfaBusy(true);
    setMfaError(null);
    try {
      await mintRecoveryBatch();
      setConfirmRegen(false);
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'Could not generate recovery codes.');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleDisable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disableFactorId || disableCode.length !== 6 || mfaBusy) return;

    setMfaBusy(true);
    setMfaError(null);
    try {
      const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
        factorId: disableFactorId,
        code: disableCode,
      });
      if (verifyError) {
        throw new Error('Invalid authenticator code. Enter a fresh 6-digit code to confirm.');
      }

      const { error: unenrollError } = await supabase.auth.mfa.unenroll({
        factorId: disableFactorId,
      });
      if (unenrollError) {
        throw new Error(unenrollError.message);
      }

      const { data: refreshed } = await supabase.auth.refreshSession();
      if (refreshed.session?.access_token) {
        supabase.realtime.setAuth(refreshed.session.access_token);
      }

      setDisableFactorId(null);
      setDisableCode('');
      // Always reload live factor list so multi-factor accounts show true remaining 2FA state.
      await loadMfaState();
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'Could not remove authenticator.');
      setDisableCode('');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleCopyText = async (value: string, onDone: () => void) => {
    try {
      await navigator.clipboard.writeText(value);
      onDone();
    } catch {
      onToast?.('Could not copy automatically — please select and copy manually.', 'error');
    }
  };

  const handleDownloadRecoveryCodes = () => {
    if (!freshRecoveryCodes) return;
    const content = [
      'Nota Two-Factor Authentication Recovery Codes',
      userEmail ? `Account: ${userEmail}` : '',
      `Generated: ${new Date().toISOString()}`,
      '',
      'Each code can be used ONCE if you lose access to your authenticator app:',
      '',
      ...freshRecoveryCodes.map((c, i) => `${i + 1}. ${c}`),
      '',
      'Store these in a password manager or printed in a safe place.',
    ].filter(Boolean).join('\n');

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nota-recovery-codes.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDownloadedCodes(true);
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newKeyName.trim() || 'Agent API Key';
    if (creatingKey) return;

    setCreatingKey(true);
    setKeysError(null);
    setCopiedApiKey(false);
    try {
      const created = await createApiKey(label);
      setCreatedSecret({ name: created.key.name, secret: created.secret });
      setApiKeys(prev => [created.key, ...prev]);
      setNewKeyName('');
    } catch (err) {
      setKeysError(err instanceof Error ? err.message : 'Could not create API key.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeApiKey = async (keyId: string) => {
    setRevokingId(keyId);
    setKeysError(null);
    try {
      const res = await revokeApiKey(keyId);
      setApiKeys(prev => prev.map(k => (k.id === keyId ? res.key : k)));
      setConfirmRevokeId(null);
    } catch (err) {
      setKeysError(err instanceof Error ? err.message : 'Could not revoke API key.');
    } finally {
      setRevokingId(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/45 backdrop-blur-sm animate-fade-in"
      onClick={() => {
        if (!dismissLocked) onClose();
      }}
      role="presentation"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="security-modal-title"
        className="w-full md:max-w-lg max-h-[92dvh] md:max-h-[85vh] nota-sheet-surface rounded-t-3xl md:rounded-3xl flex flex-col overflow-hidden animate-slide-in-up md:animate-pop-in focus:outline-none"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile bottom-sheet pull bar */}
        <div className="flex justify-center pt-2.5 pb-1 md:hidden" aria-hidden="true">
          <div className="w-10 h-1 rounded-full bg-charcoal/20 dark:bg-text-dark/25" />
        </div>

        {/* Header */}
        <div className="px-5 py-3.5 border-b border-chrome/60 dark:border-border-dark/60 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 ${
              hasVerifiedMfa
                ? 'bg-[#1F8A5B]/15 text-[#146542] dark:text-[#5EE2A8]'
                : 'bg-accent/12 text-accent dark:text-accent-dark'
            }`}>
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
              </svg>
            </span>
            <div className="min-w-0">
              <h2 id="security-modal-title" className="font-display text-lg font-bold text-charcoal dark:text-text-dark leading-tight">
                Security &amp; 2FA
              </h2>
              {userEmail && (
                <p className="text-xs text-charcoal/60 dark:text-text-dark/55 truncate">{userEmail}</p>
              )}
            </div>
          </div>
          {!dismissLocked && (
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-charcoal/60 dark:text-text-dark/60 hover:bg-charcoal/6 dark:hover:bg-white/10 transition-colors cursor-pointer"
              aria-label="Close security settings"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        {/* Section Tabs */}
        {!dismissLocked && (
          <div className="px-5 pt-3 pb-1 shrink-0">
            <div className="grid grid-cols-2 p-1 rounded-2xl nota-well">
              <button
                type="button"
                onClick={() => setActiveTab('2fa')}
                className={`min-h-[42px] text-sm font-semibold rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  activeTab === '2fa'
                    ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-sm'
                    : 'text-charcoal/65 dark:text-text-dark/65'
                }`}
              >
                <span>Two-Factor Auth</span>
                {hasVerifiedMfa && (
                  <span className="h-2 w-2 rounded-full bg-[#1F8A5B] dark:bg-[#5EE2A8]" aria-label="Active" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('keys')}
                className={`min-h-[42px] text-sm font-semibold rounded-xl transition-all cursor-pointer ${
                  activeTab === 'keys'
                    ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-sm'
                    : 'text-charcoal/65 dark:text-text-dark/65'
                }`}
              >
                Agent API Keys
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4">
          {activeTab === '2fa' || dismissLocked ? (
            <>
              {!dismissLocked && !enrollment && (
                <details className="rounded-2xl bg-paper dark:bg-paper-dark border border-chrome/60 dark:border-border-dark/60 px-4">
                  <summary className="py-4 text-sm font-bold cursor-pointer">Change password</summary>
                  <div className="pb-4">
                    <PasswordForm email={userEmail} submitLabel="Update password"
                      onSaved={() => onToast?.('Password updated.', 'success')} />
                  </div>
                </details>
              )}
              {mfaError && (
                <div role="alert" className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-300 dark:border-red-800/70 text-xs font-medium text-[#B91C1C] dark:text-[#FCA5A5]">
                  {mfaError}
                </div>
              )}

              {mfaLoading ? (
                <div className="py-10 text-center text-sm text-charcoal/55 dark:text-text-dark/55">
                  Loading two-factor status…
                </div>
              ) : pendingRecoveryRetry ? (
                /* Explicit recovery-code generation retry with safe exit so user is never trapped */
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-amber-500/12 border border-amber-500/35 space-y-2">
                    <h3 className="text-sm font-bold text-amber-900 dark:text-amber-200">
                      Finish setup: generate your recovery codes
                    </h3>
                    <p className="text-xs text-amber-900/80 dark:text-amber-200/80 leading-relaxed">
                      Your authenticator app is active, but we couldn&apos;t finish creating your backup recovery codes. Retry below so you always have a way back in if you lose your phone.
                    </p>
                  </div>
                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={mfaBusy}
                      onClick={handleRetryRecoveryGeneration}
                      className="w-full min-h-[48px] py-2.5 px-4 rounded-xl bg-[#1D63B8] hover:bg-[#1854A0] text-white font-semibold text-sm shadow-sm active:scale-[0.98] disabled:opacity-50 transition-all"
                    >
                      {mfaBusy ? 'Generating recovery codes…' : 'Retry Generating Recovery Codes'}
                    </button>
                    <button
                      type="button"
                      disabled={mfaBusy}
                      onClick={() => {
                        setPendingRecoveryRetry(false);
                        setMfaError(null);
                      }}
                      className="w-full min-h-[44px] py-2 px-4 rounded-xl border border-chrome dark:border-border-dark text-xs font-semibold text-charcoal/75 dark:text-text-dark/75 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                    >
                      Continue for now (generate codes later)
                    </button>
                  </div>
                </div>
              ) : freshRecoveryCodes ? (
                /* One-time Recovery Codes Reveal (protected across every dismissal path) */
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-1.5">
                    <h3 className="text-sm font-bold text-amber-900 dark:text-amber-300">
                      Save your recovery codes now
                    </h3>
                    <p className="text-xs text-amber-900/80 dark:text-amber-200/80 leading-relaxed">
                      Two-factor authentication is on! These 8 single-use codes are shown only once. Save them somewhere safe in case you ever lose your authenticator app.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2 p-3.5 rounded-2xl bg-paper dark:bg-paper-dark border border-chrome/70 dark:border-border-dark/70">
                    {freshRecoveryCodes.map((rc) => (
                      <div
                        key={rc}
                        className="px-2.5 py-2 rounded-lg bg-white dark:bg-charcoal-dark border border-chrome/50 dark:border-border-dark/50 text-center font-mono text-xs sm:text-sm font-semibold tracking-wider text-charcoal dark:text-text-dark select-all"
                      >
                        {rc}
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => handleCopyText(freshRecoveryCodes.join('\n'), () => setCopiedCodes(true))}
                      className="min-h-[46px] px-3 py-2.5 rounded-xl border border-chrome dark:border-border-dark bg-paper dark:bg-paper-dark text-sm font-semibold text-charcoal dark:text-text-dark hover:bg-chrome/30 dark:hover:bg-white/5 active:scale-[0.98] transition-all"
                    >
                      {copiedCodes ? 'Copied!' : 'Copy All'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadRecoveryCodes}
                      className="min-h-[46px] px-3 py-2.5 rounded-xl border border-chrome dark:border-border-dark bg-paper dark:bg-paper-dark text-sm font-semibold text-charcoal dark:text-text-dark hover:bg-chrome/30 dark:hover:bg-white/5 active:scale-[0.98] transition-all"
                    >
                      {downloadedCodes ? 'Downloaded!' : 'Download .txt'}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setFreshRecoveryCodes(null)}
                    className="w-full min-h-[48px] py-2.5 px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white font-semibold text-sm shadow-sm active:scale-[0.98] transition-all"
                  >
                    I&apos;ve Saved My Recovery Codes
                  </button>
                </div>
              ) : enrollment ? (
                /* Phone-first TOTP Enrollment Flow */
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-paper dark:bg-paper-dark border border-chrome/60 dark:border-border-dark/60 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-[#1D63B8] dark:text-[#60A5FA]">Step 1 of 2</span>
                      <button
                        type="button"
                        disabled={mfaBusy}
                        onClick={handleCancelEnrollment}
                        className="min-h-[44px] px-3 -mr-2 rounded-xl text-xs font-semibold text-charcoal/65 dark:text-text-dark/65 hover:text-charcoal dark:hover:text-text-dark hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                    <h3 className="text-sm font-bold text-charcoal dark:text-text-dark">
                      Add Nota to your authenticator app
                    </h3>
                    <p className="text-xs text-charcoal/65 dark:text-text-dark/65 leading-relaxed">
                      On your phone, tap the button below to add straight to Apple Passwords, 1Password, Google Authenticator, or Authy — or scan the QR code from another device.
                    </p>

                    <a
                      href={enrollment.uri}
                      className="flex items-center justify-center gap-2 w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#1D63B8] hover:bg-[#1854A0] text-white font-semibold text-sm shadow-sm active:scale-[0.98] transition-all"
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 1.5H8.25A2.25 2.25 0 006 3.75v16.5a2.25 2.25 0 002.25 2.25h7.5A2.25 2.25 0 0018 20.25V3.75a2.25 2.25 0 00-2.25-2.25H13.5m-3 0V3h3V1.5m-3 0h3" />
                      </svg>
                      <span>Open in Authenticator App</span>
                    </a>

                    <div className="space-y-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55">
                        Or copy setup key
                      </p>
                      <div className="flex items-center gap-2 p-2.5 rounded-xl bg-white dark:bg-charcoal-dark border border-chrome/60 dark:border-border-dark/60">
                        <code className="flex-1 text-xs font-mono font-semibold text-charcoal dark:text-text-dark break-all select-all">
                          {formatSecretGroups(enrollment.secret)}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopyText(enrollment.secret, () => setCopiedSecret(true))}
                          className="shrink-0 min-h-[44px] px-3.5 rounded-lg bg-[#1D63B8]/12 text-[#1D63B8] dark:text-[#60A5FA] text-xs font-semibold hover:bg-[#1D63B8]/20 transition-colors"
                        >
                          {copiedSecret ? 'Copied!' : 'Copy'}
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-col items-center pt-1">
                      <div className="p-3 rounded-2xl bg-white border border-chrome/60 shadow-sm">
                        <img
                          src={enrollment.qrCodeSrc}
                          alt="Scan this QR code with your authenticator app"
                          className="w-40 h-40 object-contain"
                        />
                      </div>
                    </div>
                  </div>

                  <form
                    onSubmit={handleVerifyEnrollment}
                    className="p-4 rounded-2xl bg-paper dark:bg-paper-dark border border-chrome/60 dark:border-border-dark/60 space-y-3"
                  >
                    <span className="text-xs font-bold uppercase tracking-wider text-[#1D63B8] dark:text-[#60A5FA]">Step 2 of 2</span>
                    <label
                      htmlFor="enroll-totp-code"
                      className="block text-sm font-bold text-charcoal dark:text-text-dark"
                    >
                      Enter the 6-digit code from your app
                    </label>
                    <input
                      id="enroll-totp-code"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="one-time-code"
                      enterKeyHint="done"
                      maxLength={6}
                      value={verifyCode}
                      onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="000000"
                      disabled={mfaBusy}
                      className="w-full min-h-[52px] px-4 py-2.5 text-center text-2xl font-mono font-bold tracking-[0.4em] text-charcoal dark:text-text-dark bg-white dark:bg-charcoal-dark border border-chrome dark:border-border-dark rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1D63B8]/45 focus:border-[#1D63B8]"
                      required
                    />
                    <button
                      type="submit"
                      disabled={mfaBusy || verifyCode.length !== 6}
                      className="w-full min-h-[48px] py-2.5 px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white font-semibold text-sm shadow-sm active:scale-[0.98] disabled:opacity-45 transition-all"
                    >
                      {mfaBusy ? 'Verifying & preparing backup codes…' : 'Verify & Enable 2FA'}
                    </button>
                  </form>
                </div>
              ) : hasVerifiedMfa ? (
                /* 2FA Enabled State */
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-start gap-3">
                    <span className="h-9 w-9 rounded-xl bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 flex items-center justify-center shrink-0 mt-0.5">
                      <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                      </svg>
                    </span>
                    <div className="space-y-1">
                      <h3 className="text-sm font-bold text-emerald-900 dark:text-emerald-300">
                        Two-Factor Authentication is On
                      </h3>
                      <p className="text-xs text-emerald-900/80 dark:text-emerald-200/80 leading-relaxed">
                        Every sign-in needs your authenticator code. Nobody can get into your notes with just a password.
                      </p>
                    </div>
                  </div>

                  {/* Recovery codes status & regenerate */}
                  <div className="p-4 rounded-2xl bg-paper dark:bg-paper-dark border border-chrome/60 dark:border-border-dark/60 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h4 className="text-sm font-bold text-charcoal dark:text-text-dark">Recovery Codes</h4>
                      <span className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${
                        recoveryRemaining <= 2
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'bg-charcoal/8 dark:bg-white/10 text-charcoal/75 dark:text-text-dark/75'
                      }`}>
                        {recoveryRemaining} of {recoveryTotal || 8} unused
                      </span>
                    </div>
                    <p className="text-xs text-charcoal/65 dark:text-text-dark/65 leading-relaxed">
                      Use a single-use recovery code if you ever lose your authenticator device.
                    </p>
                    {confirmRegen ? (
                      <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 space-y-2.5">
                        <p className="text-xs font-medium text-amber-900 dark:text-amber-300">
                          Generating new codes immediately invalidates all previous recovery codes. Continue?
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={mfaBusy}
                            onClick={handleRegenerateRecoveryCodes}
                            className="flex-1 min-w-[10rem] min-h-[44px] px-3 rounded-xl bg-[#B45309] hover:bg-[#92400E] text-white text-xs font-semibold transition-colors disabled:opacity-50"
                          >
                            {mfaBusy ? 'Generating…' : 'Yes, Generate 8 New Codes'}
                          </button>
                          <button
                            type="button"
                            disabled={mfaBusy}
                            onClick={() => setConfirmRegen(false)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-chrome dark:border-border-dark text-xs font-semibold text-charcoal/75 dark:text-text-dark/75"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={mfaBusy}
                        onClick={() => {
                          if (recoveryTotal === 0) {
                            void handleRegenerateRecoveryCodes();
                          } else {
                            setConfirmRegen(true);
                          }
                        }}
                        className="w-full min-h-[46px] px-4 rounded-xl border border-chrome dark:border-border-dark bg-white dark:bg-charcoal-dark text-sm font-semibold text-charcoal dark:text-text-dark hover:bg-chrome/25 dark:hover:bg-white/5 transition-colors disabled:opacity-50"
                      >
                        {recoveryTotal === 0 ? 'Generate Recovery Codes' : 'Regenerate Recovery Codes'}
                      </button>
                    )}
                  </div>

                  {/* Verified Authenticator(s) & Turn Off 2FA */}
                  <div className="p-4 rounded-2xl bg-paper dark:bg-paper-dark border border-chrome/60 dark:border-border-dark/60 space-y-3">
                    <div>
                      <h4 className="text-sm font-bold text-charcoal dark:text-text-dark">
                        {verifiedFactors.length > 1 ? 'Active Authenticators' : 'Turn Off 2FA'}
                      </h4>
                      <p className="text-xs text-charcoal/60 dark:text-text-dark/60">
                        Removing an authenticator requires a current 6-digit code from that app.
                      </p>
                    </div>

                    <div className="space-y-2.5">
                      {verifiedFactors.map(factor => {
                        const isDisabling = disableFactorId === factor.id;
                        return (
                          <div key={factor.id} className="p-3 rounded-xl bg-white dark:bg-charcoal-dark border border-chrome/50 dark:border-border-dark/50 space-y-2.5">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-charcoal dark:text-text-dark">
                                {factor.label}
                              </span>
                              {!isDisabling && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDisableFactorId(factor.id);
                                    setDisableCode('');
                                    setMfaError(null);
                                  }}
                                  className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold text-[#C81E1E] dark:text-coral hover:bg-coral/10 transition-colors"
                                >
                                  {verifiedFactors.length > 1 ? 'Remove…' : 'Disable…'}
                                </button>
                              )}
                            </div>

                            {isDisabling && (
                              <form onSubmit={handleDisable2fa} className="space-y-2.5 pt-1">
                                <label htmlFor={`disable-code-${factor.id}`} className="sr-only">
                                  Current 6-digit authenticator code
                                </label>
                                <input
                                  id={`disable-code-${factor.id}`}
                                  type="text"
                                  inputMode="numeric"
                                  pattern="[0-9]*"
                                  autoComplete="one-time-code"
                                  maxLength={6}
                                  value={disableCode}
                                  onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                                  placeholder="Enter 6-digit code"
                                  disabled={mfaBusy}
                                  className="w-full min-h-[46px] px-3.5 py-2 text-center text-lg font-mono font-bold tracking-[0.3em] text-charcoal dark:text-text-dark bg-paper dark:bg-paper-dark border border-chrome dark:border-border-dark rounded-xl focus:outline-none focus:ring-2 focus:ring-coral/40 focus:border-coral"
                                  required
                                />
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="submit"
                                    disabled={mfaBusy || disableCode.length !== 6}
                                    className="flex-1 min-w-[10rem] min-h-[44px] px-3 rounded-xl bg-[#C81E1E] hover:bg-[#9B1C1C] text-white text-xs font-semibold disabled:opacity-45 transition-all"
                                  >
                                    {mfaBusy ? 'Removing…' : verifiedFactors.length > 1 ? 'Confirm Removal' : 'Confirm & Turn Off 2FA'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={mfaBusy}
                                    onClick={() => {
                                      setDisableFactorId(null);
                                      setDisableCode('');
                                    }}
                                    className="min-h-[44px] px-3.5 rounded-xl border border-chrome dark:border-border-dark text-xs font-semibold text-charcoal/75 dark:text-text-dark/75"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </form>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                /* 2FA Off State */
                <div className="space-y-4">
                  <div className="p-5 rounded-2xl bg-paper dark:bg-paper-dark border border-chrome/60 dark:border-border-dark/60 space-y-3">
                    <h3 className="text-base font-bold text-charcoal dark:text-text-dark">
                      Protect your notes with an authenticator app
                    </h3>
                    <p className="text-xs sm:text-sm text-charcoal/70 dark:text-text-dark/70 leading-relaxed">
                      Once turned on, signing in takes your password plus a 6-digit code from your phone. Nobody can get in with only a password, and you&apos;ll get 8 backup recovery codes so you can never lock yourself out.
                    </p>
                    <button
                      type="button"
                      disabled={mfaBusy}
                      onClick={handleStartEnrollment}
                      className="w-full min-h-[48px] py-2.5 px-4 rounded-xl nota-keycap-primary font-semibold text-sm cursor-pointer"
                    >
                      {mfaBusy ? 'Preparing setup…' : 'Set Up Authenticator App'}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            /* Agent API Keys Tab */
            <div className="space-y-4">
              {keysError && (
                <div role="alert" className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-300 dark:border-red-800/70 text-xs font-medium text-[#B91C1C] dark:text-[#FCA5A5]">
                  {keysError}
                </div>
              )}

              <p className="text-xs text-charcoal/65 dark:text-text-dark/65 leading-relaxed">
                API keys let your agents like TARDIS read and edit only your notes over HTTPS. We never save your full key, and revoking one stops it right away.
              </p>

              {/* One-time reveal of newly created API key */}
              {createdSecret && (
                <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2">
                  <div className="flex items-center justify-between gap-2 -my-1.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-900 dark:text-amber-300 truncate">
                      New Key: {createdSecret.name}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setCreatedSecret(null)}
                      className="shrink-0 min-h-[44px] px-2.5 -mr-1.5 rounded-xl text-xs font-semibold text-amber-900/80 dark:text-amber-200/80 hover:bg-amber-500/15 transition-colors"
                    >
                      Dismiss
                    </button>
                  </div>
                  <p className="text-xs text-amber-900/80 dark:text-amber-200/80 leading-relaxed">
                    Copy this key now — you won&apos;t be able to view it again once you close this box.
                  </p>
                  <div className="flex items-center gap-2 p-2.5 rounded-xl bg-white dark:bg-charcoal-dark border border-amber-500/30">
                    <code className="flex-1 text-xs font-mono text-charcoal dark:text-text-dark break-all select-all">
                      {createdSecret.secret}
                    </code>
                    <button
                      type="button"
                      onClick={() => handleCopyText(createdSecret.secret, () => setCopiedApiKey(true))}
                      className="shrink-0 min-h-[44px] px-3.5 rounded-lg bg-[#1D63B8] hover:bg-[#1854A0] text-white text-xs font-semibold transition-colors"
                    >
                      {copiedApiKey ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                </div>
              )}

              {/* Create new key */}
              <form onSubmit={handleCreateApiKey} className="space-y-1.5">
                <label
                  htmlFor="new-api-key-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55 px-0.5"
                >
                  New API Key Label
                </label>
                <div className="flex gap-2">
                  <input
                    id="new-api-key-name"
                    type="text"
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    placeholder="e.g. TARDIS"
                    maxLength={80}
                    disabled={creatingKey}
                    className="flex-1 min-h-[46px] px-3.5 py-2 text-base sm:text-sm text-charcoal dark:text-text-dark bg-paper dark:bg-paper-dark border border-chrome dark:border-border-dark rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1D63B8]/45 focus:border-[#1D63B8]"
                  />
                  <button
                    type="submit"
                    disabled={creatingKey}
                    className="shrink-0 min-h-[46px] px-4 rounded-xl nota-keycap-primary text-sm font-semibold cursor-pointer"
                  >
                    {creatingKey ? 'Creating…' : 'Create'}
                  </button>
                </div>
              </form>

              {/* Key list */}
              {keysLoading ? (
                <div className="py-8 text-center text-sm text-charcoal/55 dark:text-text-dark/55">
                  Loading API keys…
                </div>
              ) : apiKeys.length === 0 ? (
                <div className="py-8 text-center text-sm text-charcoal/55 dark:text-text-dark/55 rounded-2xl bg-paper dark:bg-paper-dark border border-chrome/50 dark:border-border-dark/50">
                  No agent API keys yet.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {apiKeys.map((k) => {
                    const isRevoked = Boolean(k.revoked_at);
                    const confirming = confirmRevokeId === k.id;
                    return (
                      <div
                        key={k.id}
                        className={`p-3.5 rounded-2xl border flex flex-col gap-2 ${
                          isRevoked
                            ? 'bg-chrome/25 dark:bg-paper-dark/55 border-chrome/55 dark:border-border-dark/45'
                            : 'bg-paper dark:bg-paper-dark border-chrome/70 dark:border-border-dark/70'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-bold text-charcoal dark:text-text-dark truncate">
                                {k.name}
                              </span>
                              <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                                isRevoked
                                  ? 'bg-charcoal/12 dark:bg-white/12 text-charcoal/80 dark:text-text-dark/80'
                                  : 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                              }`}>
                                {isRevoked ? 'Revoked' : 'Active'}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 mt-1 text-xs text-charcoal/75 dark:text-text-dark/75 flex-wrap">
                              <code className="font-mono">{k.key_prefix}…</code>
                              <span>·</span>
                              <span>
                                {isRevoked
                                  ? `Revoked ${formatRelativeDate(k.revoked_at)}`
                                  : k.last_used_at
                                    ? `Last used ${formatRelativeDate(k.last_used_at)}`
                                    : 'Never used'}
                              </span>
                            </div>
                          </div>

                          {!isRevoked && !confirming && (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(k.id)}
                              className="shrink-0 min-h-[44px] px-3.5 rounded-xl text-xs font-semibold text-[#C81E1E] dark:text-coral hover:bg-coral/10 transition-colors"
                            >
                              Revoke
                            </button>
                          )}
                        </div>

                        {!isRevoked && confirming && (
                          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-chrome/50 dark:border-border-dark/50">
                            <span className="flex-1 min-w-[9rem] text-xs font-medium text-[#C81E1E] dark:text-coral">
                              Stop this key immediately?
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={revokingId === k.id}
                                onClick={() => handleRevokeApiKey(k.id)}
                                className="min-h-[44px] px-3.5 rounded-xl bg-[#C81E1E] hover:bg-[#9B1C1C] text-white text-xs font-semibold disabled:opacity-50"
                              >
                                {revokingId === k.id ? 'Revoking…' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                disabled={revokingId === k.id}
                                onClick={() => setConfirmRevokeId(null)}
                                className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-charcoal/70 dark:text-text-dark/70 hover:bg-black/5 dark:hover:bg-white/5"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SecurityModal;
