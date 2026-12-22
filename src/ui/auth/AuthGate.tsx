import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, Lock, LogIn, ShieldCheck, Terminal, UserCheck } from 'lucide-react';
import type { UserProfile } from '@/types';
import { authService, getAppMode } from '@/services';

export interface AuthGateContext {
  user: UserProfile;
  mode: 'firebase' | 'local-dev';
  onSignOut: () => Promise<void>;
}

export interface AuthGateProps {
  children: (ctx: AuthGateContext) => ReactNode;
}

export function AuthGate({ children }: AuthGateProps) {
  const mode = getAppMode();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [deniedEmail, setDeniedEmail] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [emailInput, setEmailInput] = useState('');

  useEffect(() => {
    const unsubscribe = authService.subscribeAuth((state) => {
      setUser(state.user);
      setLoading(state.loading);
      if (state.error) setAuthError(state.error);
      if (state.deniedEmail) setDeniedEmail(state.deniedEmail);
      if (state.user) {
        setAuthError(null);
        setDeniedEmail(null);
      }
    });
    return unsubscribe;
  }, []);

  const handleGoogleSignIn = async () => {
    setSubmitting(true);
    setAuthError(null);
    setDeniedEmail(null);
    try {
      const result = await authService.signInWithGoogle();
      if (!result.ok) {
        setAuthError(result.error ?? 'Access denied: this account is not on the private pod whitelist.');
        setDeniedEmail(result.deniedEmail ?? null);
      } else if (result.user) {
        setUser(result.user);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLocalLogin = async (email: string, displayName?: string) => {
    const trimmed = email.trim();
    if (!trimmed) {
      setAuthError('Please enter an email address.');
      return;
    }
    setSubmitting(true);
    setAuthError(null);
    setDeniedEmail(null);
    try {
      const result = await authService.signInLocalDev(trimmed, displayName);
      if (!result.ok) {
        setAuthError(
          result.error ?? 'Access denied: this email is not on the private pod whitelist.'
        );
        setDeniedEmail(result.deniedEmail ?? trimmed.toLowerCase());
      } else if (result.user) {
        setUser(result.user);
        setEmailInput('');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLocalEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await handleLocalLogin(emailInput);
  };

  const handleSignOut = async () => {
    await authService.signOutUser();
    setUser(null);
    setAuthError(null);
    setDeniedEmail(null);
  };

  if (loading) {
    return (
      <main
        className="min-h-screen flex items-center justify-center p-6"
        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
      >
        <div
          className="px-6 py-4 border flex items-center gap-3 text-sm"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            color: 'var(--text-secondary)',
          }}
        >
          <ShieldCheck className="w-4 h-4 animate-pulse" style={{ color: 'var(--accent-primary)' }} />
          Verifying pod whitelist session...
        </div>
      </main>
    );
  }

  if (user) {
    return <>{children({ user, mode, onSignOut: handleSignOut })}</>;
  }

  const localWhitelist = mode === 'local-dev' ? authService.getLocalDevWhitelist() : [];

  return (
    <main
      className="min-h-screen flex items-center justify-center p-6"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <div
        className="w-full max-w-lg border p-6 sm:p-8 space-y-6"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        {/* Header */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <div
                className="w-9 h-9 flex items-center justify-center border"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <Lock className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight leading-tight">
                  BH-MTG Commander Table
                </h1>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Invite-only pod &middot; Strict email whitelist enforced
                </p>
              </div>
            </div>

            {mode === 'local-dev' ? (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--status-warning)',
                  color: 'var(--status-warning)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Terminal className="w-3.5 h-3.5" />
                Local Dev Mode (No Firebase keys configured)
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--status-success)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Firebase Auth Protected
              </span>
            )}
          </div>
        </div>

        {/* Access Denied / Error Banner */}
        {authError && (
          <div
            role="alert"
            className="p-3.5 border flex items-start gap-3 text-sm"
            style={{
              backgroundColor: 'rgba(248, 113, 113, 0.08)',
              borderColor: 'var(--status-damage)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <AlertTriangle
              className="w-4 h-4 shrink-0 mt-0.5"
              style={{ color: 'var(--status-damage)' }}
            />
            <div className="space-y-1 min-w-0">
              <div className="font-semibold" style={{ color: 'var(--status-damage)' }}>
                Access Denied
              </div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                {authError}
              </p>
              {deniedEmail && (
                <p
                  className="text-xs break-all"
                  style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}
                >
                  Rejected account: {deniedEmail}
                </p>
              )}
            </div>
          </div>
        )}

        {mode === 'firebase' ? (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Sign in with your whitelisted Google account to access the Commander lobby, shared
              pod decklists, and match statistics. Unlisted or unverified emails are automatically
              signed out and blocked by Firestore security rules.
            </p>
            <button
              type="button"
              disabled={submitting}
              onClick={handleGoogleSignIn}
              className="w-full py-2.5 px-4 text-sm font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#ffffff',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <LogIn className="w-4 h-4" />
              {submitting ? 'Verifying Whitelist...' : 'Sign in with Google'}
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Quick-login buttons for the 5 pod friends */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Whitelisted Pod Accounts
                </h2>
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {localWhitelist.length} approved
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {localWhitelist.map((friend) => (
                  <button
                    key={friend.uid}
                    type="button"
                    disabled={submitting}
                    onClick={() => handleLocalLogin(friend.email, friend.displayName)}
                    className="p-2.5 border text-left flex items-center gap-2.5 transition-colors cursor-pointer hover:brightness-110 disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div
                      className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--accent-primary)',
                        border: '1px solid var(--border-strong)',
                      }}
                    >
                      {friend.displayName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">{friend.displayName}</div>
                      <div
                        className="text-[11px] truncate"
                        style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}
                      >
                        {friend.email}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t pt-4 space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                <label
                  htmlFor="local-dev-email-input"
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Sign In / Test Whitelist Enforcement
                </label>
              </div>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Enter any whitelisted address to sign in, or test a non-whitelisted email (e.g.{' '}
                <code>stranger@example.com</code>) to verify rejection.
              </p>
              <form onSubmit={handleLocalEmailSubmit} className="flex gap-2">
                <input
                  id="local-dev-email-input"
                  type="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="name@pod.local or stranger@example.com"
                  className="flex-1 px-3 py-2 text-sm border outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-medium shrink-0 cursor-pointer disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#ffffff',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  Sign In
                </button>
              </form>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
