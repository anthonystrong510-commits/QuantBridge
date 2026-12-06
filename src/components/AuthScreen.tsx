import React, { useEffect, useState } from 'react';
import { Lock, Mail, User, ShieldCheck, ArrowRight, AlertCircle } from 'lucide-react';
import { ApiError, apiFetch, isNotFoundApiError, setAuthToken } from '../api';
import {
  buildUserProfileFromFirebase,
  consumeFirebaseRedirectResult,
  registerWithFirebaseEmail,
  signInWithFirebaseEmail,
  signInWithFirebaseGoogle,
  syncFirebaseUserDocs,
} from '../firebase';
import type { UserProfile } from '../types';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile, token?: string) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'admin_setup'>('login');
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passcode, setPasscode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ needsAdminSetup: boolean }>('/api/auth/bootstrap-status')
      .then((res) => {
        setNeedsAdminSetup(res.needsAdminSetup);
        if (res.needsAdminSetup) {
          setMode('admin_setup');
        }
      })
      .catch(() => undefined);

    // Complete redirect-based Google sign-in if returning from COOP/popup fallback
    void consumeFirebaseRedirectResult().then(async (redirected) => {
      if (!redirected) return;
      setLoading(true);
      try {
        void syncFirebaseUserDocs(redirected.user);
        try {
          const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/firebase-google', {
            method: 'POST',
            body: JSON.stringify({ idToken: redirected.idToken }),
          });
          setAuthToken(res.token);
          onAuthenticated(res.user, res.token);
        } catch (err) {
          if (isNotFoundApiError(err) || (err instanceof ApiError && err.status === 503)) {
            const fbProfile = await buildUserProfileFromFirebase(redirected.user);
            onAuthenticated(fbProfile);
            return;
          }
          throw err;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Google sign-in failed.');
      } finally {
        setLoading(false);
      }
    });
  }, [onAuthenticated]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      try {
        const host = new URL(event.origin).hostname.toLowerCase();
        if (
          !host.endsWith('.run.app') &&
          !host.endsWith('.vercel.app') &&
          host !== 'localhost' &&
          host !== '127.0.0.1'
        ) {
          return;
        }
      } catch {
        return;
      }
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS' && event.data?.token) {
        setAuthToken(event.data.token);
        apiFetch<{ user: UserProfile }>('/api/auth/me')
          .then((res) => {
            onAuthenticated(res.user, event.data.token);
          })
          .catch((err) => setError(err instanceof Error ? err.message : 'Failed to complete Google sign-in.'));
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onAuthenticated]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint =
        mode === 'admin_setup'
          ? '/api/auth/bootstrap-admin'
          : mode === 'register'
            ? '/api/auth/register'
            : '/api/auth/login';

      const body =
        mode === 'admin_setup'
          ? { name, email, password, passcode: passcode || undefined }
          : mode === 'register'
            ? { name, email, password }
            : { email, password };

      try {
        const res = await apiFetch<{ token: string; user: UserProfile }>(endpoint, {
          method: 'POST',
          body: JSON.stringify(body),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user, res.token);
      } catch (err) {
        if (!isNotFoundApiError(err)) {
          throw err;
        }
        // Fallback for static Vercel hosts without Express /api runtime
        const fbCred =
          mode === 'register' || mode === 'admin_setup'
            ? await registerWithFirebaseEmail(name, email, password)
            : await signInWithFirebaseEmail(email, password);
        const fbProfile = await buildUserProfileFromFirebase(fbCred.user);
        onAuthenticated(fbProfile);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      const result = await signInWithFirebaseGoogle();
      if (result.redirected) {
        return;
      }
      void syncFirebaseUserDocs(result.user);
      try {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/firebase-google', {
          method: 'POST',
          body: JSON.stringify({ idToken: result.idToken }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user, res.token);
      } catch (err) {
        if (isNotFoundApiError(err) || (err instanceof ApiError && err.status === 503)) {
          const fbProfile = await buildUserProfileFromFirebase(result.user);
          onAuthenticated(fbProfile);
          return;
        }
        throw err;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Firebase Google sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-[#111827] border border-slate-800 rounded-2xl p-6 sm:p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-rose-500 to-emerald-500 flex items-center justify-center shrink-0">
            <svg viewBox="0 0 24 24" className="w-5 h-5 text-white" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M4 17l5-5 4 4 7-9" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M16 7h4v4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-white">QuantBridge MT5</h1>
            <p className="text-xs text-slate-400">Algorithmic Execution & Broker Terminal</p>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg mb-6">
          {needsAdminSetup && (
            <button
              type="button"
              onClick={() => {
                setMode('admin_setup');
                setError(null);
              }}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'admin_setup' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Claim Admin
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'login' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'register' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Create Account
          </button>
        </div>

        {mode === 'admin_setup' && (
          <div className="mb-5 p-3.5 rounded-xl bg-emerald-950/30 border border-emerald-800/50 text-xs text-emerald-200 flex gap-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              First-run setup: claim the primary Administrator account to manage users, USDT/BTC treasury addresses, and subscription fees.
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-rose-950/50 border border-rose-800/60 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {(mode === 'register' || mode === 'admin_setup') && (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Full Name</label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Mercer"
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg pl-9 pr-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Email Address</label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="trader@quantbridge.io"
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg pl-9 pr-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Password</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                required
                minLength={mode === 'admin_setup' ? 8 : 6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'admin_setup' ? 'Minimum 8 characters' : 'Enter password'}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg pl-9 pr-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {mode === 'admin_setup' && (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Bootstrap Passcode <span className="text-slate-500">(if configured in Secrets)</span>
              </label>
              <input
                type="password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Optional unless set in environment"
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-lg bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-white font-medium text-sm flex items-center justify-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
          >
            <span>
              {loading
                ? 'Authenticating...'
                : mode === 'admin_setup'
                  ? 'Initialize Admin Account'
                  : mode === 'register'
                    ? 'Create Trader Account'
                    : 'Sign In to Terminal'}
            </span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="my-5 flex items-center gap-3">
          <div className="h-px flex-1 bg-slate-800" />
          <span className="text-xs text-slate-500">or continue with</span>
          <div className="h-px flex-1 bg-slate-800" />
        </div>

        <button
          type="button"
          onClick={handleGoogleSignIn}
          className="w-full py-2.5 px-4 rounded-lg bg-[#0B0F17] hover:bg-slate-800/80 border border-slate-800 text-slate-200 text-sm font-medium flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24">
            <path
              fill="#EA4335"
              d="M12 5c1.6 0 3 .6 4.1 1.6l3.1-3.1C17.3 1.7 14.8 1 12 1 7.4 1 3.5 3.6 1.6 7.4l3.7 2.8C6.2 7.2 8.9 5 12 5z"
            />
            <path
              fill="#4285F4"
              d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.6l3.7 2.9c2.2-2 3.7-5 3.7-8.7z"
            />
            <path
              fill="#FBBC05"
              d="M5.3 14.8c-.2-.8-.4-1.6-.4-2.5s.2-1.7.4-2.5L1.6 7C.6 8.9 0 11.1 0 12.3s.6 3.4 1.6 5.3l3.7-2.8z"
            />
            <path
              fill="#34A853"
              d="M12 23.6c3.2 0 6-1.1 8-3l-3.7-2.9c-1.1.7-2.5 1.2-4.3 1.2-3.1 0-5.8-2.1-6.7-5l-3.7 2.8C3.5 20.9 7.4 23.6 12 23.6z"
            />
          </svg>
          <span>Sign in with Google</span>
        </button>
      </div>
    </div>
  );
}
