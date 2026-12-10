import React, { useState } from 'react';
import { X, Stethoscope, Lock, Mail, AlertCircle } from 'lucide-react';
import { UserProfile } from '../types';
import { loginUser } from '../services/api';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthSuccess: (user: UserProfile, token: string) => void;
  noticeMessage?: string;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  onAuthSuccess,
  noticeMessage,
}) => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setError(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Please enter your doctor email/username and password.');
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const session = await loginUser(identifier, password);
      onAuthSuccess(session.user, session.token);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Unable to sign in. Please verify your doctor credentials.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDemoDoctorLogin = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const session = await loginUser('doctor@netrax.ai', 'doctor123');
      onAuthSuccess(session.user, session.token);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Demo doctor login failed.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md animate-fade-in">
      <div className="max-w-md w-full p-6 sm:p-7 relative rounded-2xl border border-teal-500/30 bg-[#0a1324] shadow-[0_24px_64px_rgba(0,0,0,0.75)] pop-in">
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close doctor login modal"
          className="absolute top-5 right-5 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Header */}
        <div className="flex items-start space-x-3.5 mb-5 pr-6">
          <div className="w-10 h-10 rounded-xl bg-teal-500/15 border border-teal-500/35 flex items-center justify-center text-teal-400 shrink-0 mt-0.5">
            <Stethoscope className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="font-semibold text-base sm:text-lg text-white tracking-tight leading-snug">
              NETRA <span className="text-sky-400">X</span> Doctor Login
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Authorized ophthalmologist &amp; retina clinic sign-in
            </p>
          </div>
        </div>

        {/* Protected-Route Notice */}
        {noticeMessage && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-200 text-xs flex items-center space-x-2.5">
            <Lock className="w-4 h-4 shrink-0 text-sky-400" />
            <span className="font-medium leading-snug">{noticeMessage}</span>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-rose-950/70 border border-rose-500/45 text-rose-200 text-xs flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleLoginSubmit} className="space-y-4">
          <div>
            <label htmlFor="auth-identifier" className="block text-xs font-medium text-slate-300 mb-1.5">
              Doctor Email or Username
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5 pointer-events-none" />
              <input
                id="auth-identifier"
                type="text"
                placeholder="doctor@netrax.ai"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                className="clinical-input w-full pl-10 pr-3.5 py-2.5 text-xs rounded-xl border border-white/15 bg-slate-950/80 text-white placeholder-slate-500 focus:border-teal-400 focus:outline-none transition"
              />
            </div>
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5 pointer-events-none" />
              <input
                id="auth-password"
                type="password"
                placeholder="Enter doctor password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="clinical-input w-full pl-10 pr-3.5 py-2.5 text-xs rounded-xl border border-white/15 bg-slate-950/80 text-white placeholder-slate-500 focus:border-teal-400 focus:outline-none transition"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-sky-400 to-teal-400 hover:from-sky-300 hover:to-teal-300 disabled:opacity-60 text-slate-950 text-xs sm:text-sm font-semibold transition-all shadow-md shadow-sky-500/20 active:scale-[0.99]"
          >
            {isLoading ? 'Verifying Doctor Credentials...' : 'Doctor Login'}
          </button>

          <div className="pt-3 border-t border-white/10">
            <button
              type="button"
              onClick={handleDemoDoctorLogin}
              disabled={isLoading}
              className="w-full p-2.5 rounded-xl bg-slate-950/75 hover:bg-slate-900 border border-teal-500/30 hover:border-teal-400/60 flex items-center justify-between transition text-left"
            >
              <div className="flex items-center space-x-2.5 min-w-0">
                <Stethoscope className="w-4 h-4 text-teal-400 shrink-0" />
                <div className="min-w-0">
                  <div className="font-semibold text-white text-xs leading-tight">
                    Clinic Demo Doctor Sign-In
                  </div>
                  <div className="text-[11px] text-teal-300/90 font-mono truncate mt-0.5">
                    doctor@netrax.ai
                  </div>
                </div>
              </div>
              <span className="text-[11px] font-semibold text-sky-300 shrink-0">Sign In →</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
