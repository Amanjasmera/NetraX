import React, { useState } from 'react';
import { X, ShieldCheck, Stethoscope, User as UserIcon, Lock, Mail, Check, AlertCircle } from 'lucide-react';
import { UserProfile } from '../types';
import { loginUser, registerUser, demoSwitchRole } from '../services/api';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthSuccess: (user: UserProfile, token: string) => void;
  initialMode?: 'login' | 'register';
  initialRole?: 'user' | 'doctor';
  noticeMessage?: string;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  onAuthSuccess,
  initialMode = 'login',
  initialRole = 'user',
  noticeMessage,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);

  // Login fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loginRole, setLoginRole] = useState<'user' | 'doctor'>(initialRole);

  // Register fields
  const [regFullName, setRegFullName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regRole, setRegRole] = useState<'user' | 'doctor'>(initialRole);
  const [regLicense, setRegLicense] = useState('');

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync role and mode when opened or when initialRole/initialMode prop changes
  React.useEffect(() => {
    if (isOpen) {
      if (initialRole) {
        setLoginRole(initialRole);
        setRegRole(initialRole);
      }
      if (initialMode) {
        setMode(initialMode);
      }
      setError(null);
    }
  }, [isOpen, initialRole, initialMode]);

  if (!isOpen) return null;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Please enter your email or username and password.');
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const session = await loginUser(identifier, password, loginRole);
      onAuthSuccess(session.user, session.token);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Unable to sign in. Please check your credentials.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regFullName.trim() || !regEmail.trim() || !regPassword) {
      setError('Please complete all required account fields.');
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const session = await registerUser({
        full_name: regFullName.trim(),
        email: regEmail.trim(),
        password: regPassword,
        role: regRole,
        license_id: regRole === 'doctor' && regLicense.trim() ? regLicense.trim() : undefined,
      });
      onAuthSuccess(session.user, session.token);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Registration failed. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleQuickDemo = async (role: 'user' | 'doctor') => {
    setIsLoading(true);
    setError(null);
    try {
      const session = await demoSwitchRole(role === 'doctor' ? 'Doctor' : 'User');
      onAuthSuccess(session.user, session.token);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Quick demo sign-in failed.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md animate-fade-in">
      <div className="max-w-md w-full p-6 sm:p-7 relative rounded-2xl border border-sky-500/25 bg-[#0a1324] shadow-[0_24px_64px_rgba(0,0,0,0.7)] pop-in">
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close authentication modal"
          className="absolute top-5 right-5 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Header */}
        <div className="flex items-start space-x-3.5 mb-6 pr-6">
          <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/35 flex items-center justify-center text-sky-400 shrink-0 mt-0.5">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="font-semibold text-base sm:text-lg text-white tracking-tight leading-snug">
              NETRA <span className="text-sky-400">X</span> Clinical Portal
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Sign in to access retinal screening and clinical reports
            </p>
          </div>
        </div>

        {/* Optional Protected-Route Notice */}
        {noticeMessage && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-200 text-xs flex items-center space-x-2.5">
            <Lock className="w-4 h-4 shrink-0 text-sky-400" />
            <span className="font-medium leading-snug">{noticeMessage}</span>
          </div>
        )}

        {/* Mode Switcher: Sign In vs Create Account */}
        <div className="grid grid-cols-2 rounded-xl bg-slate-950/90 p-1 border border-white/10 mb-5 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`py-2 rounded-lg transition-all ${
              mode === 'login'
                ? 'bg-sky-500 text-slate-950 font-semibold shadow-sm'
                : 'text-slate-400 hover:text-white'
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
            className={`py-2 rounded-lg transition-all ${
              mode === 'register'
                ? 'bg-sky-500 text-slate-950 font-semibold shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Create Account
          </button>
        </div>

        {/* Clean Error Alert */}
        {error && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs flex items-start space-x-2.5 leading-relaxed">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
            <span className="font-medium">{error}</span>
          </div>
        )}

        {/* Mode 1: Sign In */}
        {mode === 'login' ? (
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            {/* Role Selector Cards */}
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-2">
                Account Type
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setLoginRole('user');
                    setError(null);
                  }}
                  className={`p-3 rounded-xl border text-left transition-all flex items-center space-x-2.5 ${
                    loginRole === 'user'
                      ? 'border-sky-400 bg-sky-500/15 text-white shadow-sm'
                      : 'border-white/10 bg-slate-950/60 text-slate-400 hover:border-white/25 hover:text-slate-200'
                  }`}
                >
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      loginRole === 'user' ? 'bg-sky-500/20 text-sky-300' : 'bg-slate-900 text-slate-400'
                    }`}
                  >
                    <UserIcon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white leading-tight">User</div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                      Patient / Screening
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setLoginRole('doctor');
                    setError(null);
                  }}
                  className={`p-3 rounded-xl border text-left transition-all flex items-center space-x-2.5 ${
                    loginRole === 'doctor'
                      ? 'border-teal-400 bg-teal-500/15 text-white shadow-sm'
                      : 'border-white/10 bg-slate-950/60 text-slate-400 hover:border-white/25 hover:text-slate-200'
                  }`}
                >
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      loginRole === 'doctor' ? 'bg-teal-500/20 text-teal-300' : 'bg-slate-900 text-slate-400'
                    }`}
                  >
                    <Stethoscope className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white leading-tight">Doctor</div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                      Ophthalmologist
                    </div>
                  </div>
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="auth-identifier" className="block text-xs font-medium text-slate-300 mb-1.5">
                Email or Username
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5 pointer-events-none" />
                <input
                  id="auth-identifier"
                  type="text"
                  placeholder="user@netrax.ai or doctor@netrax.ai"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                  className="clinical-input w-full pl-10 pr-3.5 py-2.5 text-xs rounded-xl border border-white/15 bg-slate-950/80 text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none transition"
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
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="clinical-input w-full pl-10 pr-3.5 py-2.5 text-xs rounded-xl border border-white/15 bg-slate-950/80 text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none transition"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-sky-400 to-cyan-400 hover:from-sky-300 hover:to-cyan-300 disabled:opacity-60 text-slate-950 text-xs sm:text-sm font-semibold transition-all shadow-md shadow-sky-500/20 active:scale-[0.99]"
            >
              {isLoading ? 'Signing In...' : 'Sign In'}
            </button>

            {/* Quick Demo Access */}
            <div className="pt-4 border-t border-white/10 space-y-2.5">
              <div className="text-[11px] font-medium text-slate-400">
                Quick Demo Access:
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => handleQuickDemo('user')}
                  disabled={isLoading}
                  className="p-2.5 rounded-xl bg-slate-950/75 hover:bg-slate-900 border border-sky-500/25 hover:border-sky-400/60 text-left flex items-center space-x-2.5 transition"
                >
                  <UserIcon className="w-4 h-4 text-sky-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold text-white text-xs leading-tight">User Demo</div>
                    <div className="text-[10px] text-sky-300/90 font-mono truncate mt-0.5">
                      user@netrax.ai
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleQuickDemo('doctor')}
                  disabled={isLoading}
                  className="p-2.5 rounded-xl bg-slate-950/75 hover:bg-slate-900 border border-teal-500/25 hover:border-teal-400/60 text-left flex items-center space-x-2.5 transition"
                >
                  <Stethoscope className="w-4 h-4 text-teal-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold text-white text-xs leading-tight">Doctor Demo</div>
                    <div className="text-[10px] text-teal-300/90 font-mono truncate mt-0.5">
                      doctor@netrax.ai
                    </div>
                  </div>
                </button>
              </div>
            </div>
          </form>
        ) : (
          /* Mode 2: Create Account */
          <form onSubmit={handleRegisterSubmit} className="space-y-3.5">
            <div>
              <label htmlFor="reg-fullname" className="block text-xs font-medium text-slate-300 mb-1.5">
                Full Name
              </label>
              <input
                id="reg-fullname"
                type="text"
                placeholder="e.g. Aarav Sharma or Dr. Rajesh Verma"
                value={regFullName}
                onChange={(e) => setRegFullName(e.target.value)}
                required
                className="clinical-input w-full px-3.5 py-2.5 text-xs rounded-xl border border-white/15 bg-slate-950/80 text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none transition"
              />
            </div>

            <div>
              <label htmlFor="reg-email" className="block text-xs font-medium text-slate-300 mb-1.5">
                Email Address
              </label>
              <input
                id="reg-email"
                type="email"
                placeholder="name@clinic.org"
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
                required
                className="clinical-input w-full px-3.5 py-2.5 text-xs rounded-xl border border-white/15 bg-slate-950/80 text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none transition"
              />
            </div>

            <div>
              <label htmlFor="reg-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                Password
              </label>
              <input
                id="reg-password"
                type="password"
                placeholder="At least 6 characters"
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                required
                className="clinical-input w-full px-3.5 py-2.5 text-xs rounded-xl border border-white/15 bg-slate-950/80 text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none transition"
              />
            </div>

            {/* Account Type Cards */}
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-2">
                Account Type
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setRegRole('user')}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    regRole === 'user'
                      ? 'bg-sky-500/15 border-sky-400 text-white shadow-sm'
                      : 'bg-slate-950/60 border-white/10 text-slate-400 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center space-x-2">
                    <UserIcon className="w-4 h-4 text-sky-400 shrink-0" />
                    <span className="text-xs font-semibold text-white">User</span>
                    {regRole === 'user' && <Check className="w-3.5 h-3.5 text-sky-400 ml-auto shrink-0" />}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 leading-tight">
                    Patient / Screening
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setRegRole('doctor')}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    regRole === 'doctor'
                      ? 'bg-teal-500/15 border-teal-400 text-white shadow-sm'
                      : 'bg-slate-950/60 border-white/10 text-slate-400 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center space-x-2">
                    <Stethoscope className="w-4 h-4 text-teal-400 shrink-0" />
                    <span className="text-xs font-semibold text-white">Doctor</span>
                    {regRole === 'doctor' && <Check className="w-3.5 h-3.5 text-teal-400 ml-auto shrink-0" />}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 leading-tight">
                    Ophthalmologist
                  </p>
                </button>
              </div>
            </div>

            {regRole === 'doctor' && (
              <div className="pop-in">
                <label htmlFor="reg-license" className="block text-xs font-medium text-teal-300 mb-1.5">
                  Medical License ID (Optional)
                </label>
                <input
                  id="reg-license"
                  type="text"
                  placeholder="e.g. MCI-48921"
                  value={regLicense}
                  onChange={(e) => setRegLicense(e.target.value)}
                  className="clinical-input w-full px-3.5 py-2.5 text-xs rounded-xl border border-white/15 bg-slate-950/80 text-white placeholder-slate-500 focus:border-teal-400 focus:outline-none transition"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-sky-400 to-cyan-400 hover:from-sky-300 hover:to-cyan-300 disabled:opacity-60 text-slate-950 text-xs sm:text-sm font-semibold transition-all shadow-md shadow-sky-500/20 active:scale-[0.99] mt-2"
            >
              {isLoading
                ? 'Creating Account...'
                : regRole === 'doctor'
                ? 'Create Doctor Account'
                : 'Create User Account'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
